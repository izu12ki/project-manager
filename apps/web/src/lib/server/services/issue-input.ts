// 課題の起票・更新の入力検証と、書き込む値の組み立て。1 件の起票・更新と一括 API の両方から使う。
// DB に触れない同期関数にしておき、問い合わせは loadFieldSets（一括）・loadCreateRows / loadUpdateRows（1 件）で
// まとめて先に済ませる。
import { and, asc, eq, isNull, sql, type Placeholder, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { inList } from '../db/limits';
import { uuidv7 } from 'uuidv7';
import * as v from 'valibot';
import {
	INITIAL_STATUS,
	PRIORITIES,
	PRIORITY_LABEL,
	RESOLUTIONS,
	RESOLUTION_LABEL,
	type IssueChangeItem,
	type StatusDef
} from '#lib/labels.ts';
import { authorize, type Actor } from '../authz';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { cachedRead } from '../db/cached-read';
import { category, comment, issue, issueType, milestone, user } from '../db/schema';
import { AppError } from '../errors';
import type { IssueEvent } from '../notifications';
import {
	DateOrEmptySchema as DateOrEmpty,
	emptyToNull,
	HoursOrEmptySchema as HoursOrEmpty,
	parse
} from '../validation';
import {
	appliesTo,
	customValueText,
	visibleCustomValues,
	parseCustomValue,
	type CustomFieldDef,
	type CustomValue,
	type CustomValues,
	type CustomValuesPatch
} from '#lib/custom-fields.ts';
import { webhooksQuery } from '../webhooks/query';
import { extractMentionIds } from '#lib/mentions.ts';
import { customFieldsQuery, toCustomFieldDef } from './custom-fields';
import { assignableAmongQuery, idsFromJson, participantIdsSql } from './involved-users';
import { issueRowRead } from './issue-detail';
import {
	categoriesQuery,
	issueTypesQuery,
	listStatusesOf,
	milestonesQuery,
	statusesQuery
} from './issue-fields';
import {
	byProjectId,
	cachedByKey,
	checkProjectAccess,
	ofProject,
	projectAccessRead,
	type ProjectCond
} from './project-access';
import { assignableUsersQuery, listAssignableUsers } from './projects';

/** customValues は変えたキーだけの差分（null はその属性を未設定に戻す）。書き込みは issueSetValues */
export type IssuePatch = Omit<Partial<typeof issue.$inferInsert>, 'customValues'> & {
	customValues?: CustomValuesPatch;
};
export type IssueRow = typeof issue.$inferSelect;
/** insert する値のうち、projectId・number・position 以外（呼び出し側で足す） */
export type CreateValues = Omit<typeof issue.$inferInsert, 'projectId' | 'number' | 'position'> & {
	id: string;
	status: string;
	description: string;
};

/** 親課題の候補を確かめるための、プロジェクトの課題の最小限の情報 */
export type IssueRef = {
	id: string;
	number: number;
	title: string;
	parentId: string | null;
	deleted: boolean;
};

/** プロジェクトの分類項目・担当可能な人（id → 名前）・課題（親子関係の検証用） */
export type FieldSets = {
	statuses: StatusDef[];
	typeIds: Map<string, string>;
	/** 反復順はプロジェクトのカテゴリー順（作成順） */
	categoryIds: Map<string, string>;
	milestoneIds: Map<string, string>;
	/** 完了済みのマイルストーン（新しく割り当てられない） */
	completedMilestoneIds: Set<string>;
	/**
	 * 担当可能な人（無効化を除く管理者と参加者）の id → 名前。担当者の検証・変更履歴の名前・通知の宛先に使う。
	 * 一括の操作ではプロジェクトの全員、1 件の起票・保存ではそのうち少なくともこの操作に関わる人
	 * （入力の担当者・メンション、課題の報告者・今の担当者・コメントした人）だけ
	 */
	assignable: Map<string, string>;
	issuesByNumber: Map<number, IssueRef>;
	issuesById: Map<string, IssueRef>;
	/** 削除されていない子課題を持つ課題の id */
	parentIds: Set<string>;
	/** カスタム属性の定義（設定の順） */
	customFields: CustomFieldDef[];
};

export const MAX_ASSIGNEES = 10;

export async function loadFieldSets(db: DB, projectId: string): Promise<FieldSets> {
	const [statuses, types, categories, milestones, assignable, issues, customFields] =
		await Promise.all([
			listStatusesOf(db, projectId),
			db
				.select({ id: issueType.id, name: issueType.name })
				.from(issueType)
				.where(eq(issueType.projectId, projectId)),
			db
				.select({ id: category.id, name: category.name })
				.from(category)
				.where(eq(category.projectId, projectId))
				.orderBy(asc(category.createdAt), asc(category.id)),
			db
				.select({ id: milestone.id, name: milestone.name, completedAt: milestone.completedAt })
				.from(milestone)
				.where(eq(milestone.projectId, projectId)),
			listAssignableUsers(db, projectId),
			db
				.select({
					id: issue.id,
					number: issue.number,
					title: issue.title,
					parentId: issue.parentId,
					deletedAt: issue.deletedAt
				})
				.from(issue)
				.where(eq(issue.projectId, projectId)),
			customFieldsQuery(db, byProjectId(projectId))
		]);
	const refs: IssueRef[] = issues.map(({ deletedAt, ...r }) => ({ ...r, deleted: !!deletedAt }));
	const toMap = (rows: { id: string; name: string }[]) => new Map(rows.map((r) => [r.id, r.name]));
	return {
		statuses,
		typeIds: toMap(types),
		categoryIds: toMap(categories),
		milestoneIds: toMap(milestones),
		completedMilestoneIds: new Set(milestones.filter((m) => m.completedAt).map((m) => m.id)),
		assignable: toMap(assignable),
		issuesByNumber: new Map(refs.map((r) => [r.number, r])),
		issuesById: new Map(refs.map((r) => [r.id, r])),
		parentIds: new Set(refs.filter((r) => !r.deleted && r.parentId).map((r) => r.parentId!)),
		customFields: customFields.map(toCustomFieldDef)
	};
}

// 1 件の起票・更新で読むもの。loadFieldSets はプロジェクトのすべての課題を読む（一括 API の親子関係の検証に要る）が、
// 1 件では親に指定した課題と、更新する課題の親・子課題の有無だけで足りる。課題の多いプロジェクトで全件を読むと
// それだけで Workers Free の 10ms の多くを使うため（3,000 件で手元 1〜2ms）。
// 分類項目・担当可能な人・アクセス権と合わせて、プロジェクトキーの副問い合わせで絞り 1 回の batch（1 往復）で読む
const statusesOf = cachedByKey(statusesQuery);
const issueTypesOf = cachedByKey(issueTypesQuery);
const categoriesOf = cachedByKey(categoriesQuery);
const milestonesOf = cachedByKey(milestonesQuery);
const assignableOf = cachedByKey(assignableUsersQuery);
const customFieldsOf = cachedByKey(customFieldsQuery);

const child = alias(issue, 'child');
const target = alias(issue, 'target');

/** 番号の課題（の ID）。プロジェクトで絞る副問い合わせ */
const issueIdOf = (db: DB, of: ProjectCond, number: Placeholder) =>
	db
		.select({ id: target.id })
		.from(target)
		.where(and(of(target.projectId), eq(target.number, number)));

/** 番号で指定した課題（親課題の候補） */
const issueRefRead = cachedRead(['key', 'number'], (db, p) =>
	db
		.select({
			id: issue.id,
			number: issue.number,
			title: issue.title,
			parentId: issue.parentId,
			deletedAt: issue.deletedAt
		})
		.from(issue)
		.where(and(ofProject(db, p.key)(issue.projectId), eq(issue.number, p.number)))
);

/** 番号の課題に、削除していない子課題があれば 1 行 */
const childRead = cachedRead(['key', 'number'], (db, p) =>
	db
		.select({ id: child.id })
		.from(child)
		.where(
			and(
				inList(child.parentId, issueIdOf(db, ofProject(db, p.key), p.number)),
				isNull(child.deletedAt)
			)
		)
		.limit(1)
);

/** 番号の課題にコメントした人（通知の受信者を決めるのに使う） */
const commentersRead = cachedRead(['key', 'number'], (db, p) =>
	db
		.selectDistinct({ id: comment.authorId })
		.from(comment)
		.where(inList(comment.issueId, issueIdOf(db, ofProject(db, p.key), p.number)))
);

/** ステータスの列の末尾の位置（新しく入れる課題はその後ろに置く）。削除した課題も含める */
const tailRead = cachedRead(['key', 'status'], (db, p) =>
	db
		.select({ max: sql<string | null>`max(${issue.position})`.as('max_position') })
		.from(issue)
		.where(and(ofProject(db, p.key)(issue.projectId), eq(issue.status, p.status)))
);

/** 入力の親課題の番号（検証前。検証は prepareCreate・preparePatch で行う）。指定がない・読めなければ undefined */
function rawParentNumber(input: unknown): number | undefined {
	const raw = (input as { parentNumber?: unknown } | null)?.parentNumber;
	const r = v.safeParse(ParentSchema, raw);
	return r.success && typeof r.output === 'number' ? r.output : undefined;
}

/** 入力のステータス（検証前） */
function rawStatus(input: unknown): string | undefined {
	const s = (input as { status?: unknown } | null)?.status;
	return typeof s === 'string' && s !== '' ? s : undefined;
}

/**
 * 入力（検証前）から、1 件の起票・保存に関わる人の ID を取り出す（担当者候補を全員ではなく、この人たちだけ読む）。
 * 担当者は空でない文字列を重複なく MAX_ASSIGNEES 人まで（検証は重複と空文字を除いてから人数を確かめるので、
 * 検証を通る入力の担当者はすべて入る）。メンションは説明が上限の長さ以下のときだけ。形が違えば無視する（検証で弾く）
 */
export function rawInvolvedIds(input: unknown): string[] {
	const { assigneeIds, description } = (input ?? {}) as {
		assigneeIds?: unknown;
		description?: unknown;
	};
	const assignees = Array.isArray(assigneeIds)
		? [...new Set(assigneeIds.filter((id): id is string => typeof id === 'string' && id !== ''))]
		: [];
	const mentions =
		typeof description === 'string' && description.length <= MAX_DESCRIPTION
			? extractMentionIds(description)
			: [];
	return [...new Set([...assignees.slice(0, MAX_ASSIGNEES), ...mentions])];
}

/** 起票に関わる人のうち担当可能な人。ids は rawInvolvedIds の JSON */
const involvedForCreateRead = cachedRead(['key', 'ids'], (db, p) =>
	assignableAmongQuery(db, ofProject(db, p.key), [idsFromJson(p.ids)])
);

/** 保存に関わる人（入力の人と、課題の報告者・今の担当者・コメントした人）のうち担当可能な人 */
const involvedForUpdateRead = cachedRead(['key', 'number', 'ids'], (db, p) => {
	const of = ofProject(db, p.key);
	return assignableAmongQuery(db, of, [
		idsFromJson(p.ids),
		participantIdsSql(issueIdOf(db, of, p.number))
	]);
});

/** 読み取りの文を名前付きで 1 回の ctx.readBatch に入れる。null の文は送らず、結果は undefined */
async function readNamed<T extends Record<string, unknown>>(
	ctx: AppContext,
	items: T
): Promise<{ [K in keyof T]: null extends T[K] ? Awaited<T[K]> | undefined : Awaited<T[K]> }> {
	const keys = Object.keys(items).filter((k) => items[k] !== null);
	const results = await (ctx.readBatch as (items: unknown[]) => Promise<unknown[]>)(
		keys.map((k) => items[k])
	);
	return Object.fromEntries(keys.map((k, i) => [k, results[i]])) as never;
}

function fieldReads(ctx: AppContext, key: string) {
	const { db } = ctx;
	return {
		access: projectAccessRead(ctx, key),
		statuses: statusesOf(db, key),
		types: issueTypesOf(db, key),
		categories: categoriesOf(db, key),
		milestones: milestonesOf(db, key),
		customFields: customFieldsOf(db, key)
	};
}

function toFieldSets(
	rows: {
		statuses: StatusDef[];
		types: { id: string; name: string }[];
		categories: { id: string; name: string }[];
		milestones: { id: string; name: string; completedAt: Date | null }[];
		assignable: { id: string; name: string }[];
		customFields: Parameters<typeof toCustomFieldDef>[0][];
	},
	refs: IssueRef[],
	parentIds: Set<string>
): FieldSets {
	const toMap = (rows: { id: string; name: string }[]) => new Map(rows.map((r) => [r.id, r.name]));
	return {
		statuses: rows.statuses,
		typeIds: toMap(rows.types),
		categoryIds: toMap(rows.categories),
		milestoneIds: toMap(rows.milestones),
		completedMilestoneIds: new Set(rows.milestones.filter((m) => m.completedAt).map((m) => m.id)),
		assignable: toMap(rows.assignable),
		issuesByNumber: new Map(refs.map((r) => [r.number, r])),
		issuesById: new Map(refs.map((r) => [r.id, r])),
		parentIds,
		customFields: rows.customFields.map(toCustomFieldDef)
	};
}

/** ステータスだけの FieldSets（カンバンの移動の検証と変更履歴に使う） */
export function statusFieldSets(statuses: StatusDef[]): FieldSets {
	return toFieldSets(
		{ statuses, types: [], categories: [], milestones: [], assignable: [], customFields: [] },
		[],
		new Set()
	);
}

const toRef = ({ deletedAt, ...r }: Omit<IssueRef, 'deleted'> & { deletedAt: Date | null }) => ({
	...r,
	deleted: !!deletedAt
});

/**
 * 1 件の起票に要る行を 1 往復で読む。fields の課題は親に指定した課題だけ（prepareCreate の検証に足りる）。
 * tail は入力のステータス（なければ最初のステータス）の列の末尾の位置。
 * プロジェクトが見つからない・参加していなければ not_found
 */
export async function loadCreateRows(ctx: AppContext, key: string, input: unknown) {
	const parentNumber = rawParentNumber(input);
	const rows = await readNamed(ctx, {
		...fieldReads(ctx, key),
		assignable: involvedForCreateRead(ctx.db, { key, ids: JSON.stringify(rawInvolvedIds(input)) }),
		parent: parentNumber === undefined ? null : issueRefRead(ctx.db, { key, number: parentNumber }),
		tail: tailRead(ctx.db, { key, status: rawStatus(input) ?? INITIAL_STATUS })
	});
	const project = checkProjectAccess(ctx, rows.access);
	return {
		project,
		fields: toFieldSets(rows, (rows.parent ?? []).map(toRef), new Set()),
		tail: rows.tail[0]?.max ?? null
	};
}

/**
 * 1 件の更新に要る行を 1 往復で読む。fields の課題は、親に指定した課題・今の親課題と、子課題があればこの課題の ID
 * （preparePatch・describeChanges に足りる）。tail は入力にステータスがあれば、その列の末尾の位置。
 * commenterIds はこの課題にコメントした人（通知に使う）。
 * プロジェクト・課題が見つからなければ not_found
 */
export async function loadUpdateRows(ctx: AppContext, key: string, number: number, input: unknown) {
	const { db } = ctx;
	const parentNumber = rawParentNumber(input);
	const status = rawStatus(input);
	const rows = await readNamed(ctx, {
		...fieldReads(ctx, key),
		assignable: involvedForUpdateRead(db, {
			key,
			number,
			ids: JSON.stringify(rawInvolvedIds(input))
		}),
		issue: issueRowRead(db, key, number),
		parent: parentNumber === undefined ? null : issueRefRead(db, { key, number: parentNumber }),
		child: childRead(db, { key, number }),
		commenters: commentersRead(db, { key, number }),
		tail: status === undefined ? null : tailRead(db, { key, status })
	});
	const project = checkProjectAccess(ctx, rows.access);
	const [row] = rows.issue;
	if (!row) throw new AppError('not_found', '課題が見つかりません');
	const cur = row.issue;
	const refs = (rows.parent ?? []).map(toRef);
	// 今の親課題（変更履歴に「#12 タイトル」で残す）。親課題は子課題を持つので削除されていない（削除で親子を外す）
	if (cur.parentId && row.parentNumber !== null) {
		refs.push({
			id: cur.parentId,
			number: row.parentNumber,
			title: row.parentTitle!,
			parentId: null,
			deleted: false
		});
	}
	return {
		project,
		cur,
		fields: toFieldSets(rows, refs, new Set(rows.child.length > 0 ? [cur.id] : [])),
		tail: rows.tail?.[0]?.max ?? null,
		commenterIds: rows.commenters.map((c) => c.id)
	};
}

/** 番号の課題（プロジェクトで絞る。(project_id, number) の索引で引き、プロジェクトの全課題は読まない） */
export function bulkEditIssuesQuery(db: DB, key: string, numbers: number[]) {
	return db
		.select()
		.from(issue)
		.where(and(ofProject(db, key)(issue.projectId), inList(issue.number, numbers)));
}

/** 番号の課題にコメントした人（課題ごと） */
export function bulkEditCommentersQuery(db: DB, key: string, numbers: number[]) {
	const ids = db
		.select({ id: issue.id })
		.from(issue)
		.where(and(ofProject(db, key)(issue.projectId), inList(issue.number, numbers)));
	return db
		.selectDistinct({ issueId: comment.issueId, id: comment.authorId })
		.from(comment)
		.where(inList(comment.issueId, ids));
}

/**
 * 画面のまとめて操作（1 回 25 件ほど）に要る行を 1 往復で読む。fields の課題は空（親課題は変えないので要らない。
 * プロジェクトの全課題は読まない）。rows は番号の課題（削除済みも含む。無い番号は入らない）。
 * tail は opts.status の列の末尾の位置、existingCommentIds は opts.commentIds のうちすでにあるコメント（送り直しの判定）。
 * プロジェクトが見つからない・参加していなければ not_found
 */
export async function loadBulkEditRows(
	ctx: AppContext,
	key: string,
	numbers: number[],
	opts: { status?: string; commentIds?: string[] }
) {
	const { db } = ctx;
	const commentIds = opts.commentIds ?? [];
	const rows = await readNamed(ctx, {
		...fieldReads(ctx, key),
		assignable: assignableOf(db, key),
		issues: bulkEditIssuesQuery(db, key, numbers),
		// Webhook の送り先。dispatchWebhooks に渡して、送るときに読み直さない
		hooks: webhooksQuery(db, ofProject(db, key)),
		// 通知の受け取り手（コメントした人）。notifyBulk に渡して、書き込みの後に読み直さない
		commenters: bulkEditCommentersQuery(db, key, numbers),
		tail: opts.status === undefined ? null : tailRead(db, { key, status: opts.status }),
		comments:
			commentIds.length === 0
				? null
				: db.select({ id: comment.id }).from(comment).where(inList(comment.id, commentIds))
	});
	const project = checkProjectAccess(ctx, rows.access);
	return {
		project,
		fields: toFieldSets(rows, [], new Set()),
		rows: rows.issues,
		tail: rows.tail?.[0]?.max ?? null,
		existingCommentIds: new Set((rows.comments ?? []).map((c) => c.id)),
		commenters: rows.commenters,
		hooks: rows.hooks
	};
}

const TitleSchema = v.pipe(
	v.string(),
	v.trim(),
	v.minLength(1, 'タイトルを入力してください'),
	v.maxLength(200, 'タイトルは200文字以内で入力してください')
);
const MAX_DESCRIPTION = 50_000;
const DescriptionSchema = v.pipe(
	v.string(),
	v.maxLength(MAX_DESCRIPTION, '説明は50,000文字以内で入力してください')
);
export const StatusSchema = v.pipe(v.string(), v.minLength(1, 'ステータスを選択してください'));
const ResolutionOrEmpty = v.union(
	[v.literal(''), v.picklist(RESOLUTIONS)],
	'完了理由を選択してください'
);

/** '' は担当者なし。重複と空文字は除き、指定した順を保つ */
const AssigneeIdsSchema = v.pipe(
	v.union([v.literal(''), v.array(v.string())], '担当者は ID の配列で指定してください'),
	v.transform((ids) => [...new Set(ids === '' ? [] : ids.filter(Boolean))]),
	v.maxLength(MAX_ASSIGNEES, `担当者は${MAX_ASSIGNEES}人までです`)
);
/** '' はカテゴリーなし。重複と空文字は除く（並びは保存時にプロジェクトのカテゴリー順にする） */
const CategoryIdsSchema = v.pipe(
	v.union([v.literal(''), v.array(v.string())], 'カテゴリーは ID の配列で指定してください'),
	v.transform((ids) => [...new Set(ids === '' ? [] : ids.filter(Boolean))])
);
/** '' は親課題なし。番号（12）か課題キー（ACME-12）で指定する */
const ParentSchema = v.union(
	[
		v.literal(''),
		v.pipe(v.number(), v.integer(), v.minValue(1)),
		v.pipe(
			v.string(),
			v.trim(),
			v.regex(/^(?:[A-Za-z][A-Za-z0-9_]*-|#)?\d{1,9}$/),
			v.transform((s) => Number(s.match(/\d+$/)![0]))
		)
	],
	'親課題は課題番号か課題キーで指定してください'
);

const CreateInput = v.object({
	title: TitleSchema,
	typeId: v.optional(v.string()),
	description: v.optional(DescriptionSchema, ''),
	status: v.optional(StatusSchema, INITIAL_STATUS),
	priority: v.optional(v.picklist(PRIORITIES), 'none'),
	startDate: v.optional(DateOrEmpty),
	dueDate: v.optional(DateOrEmpty),
	estimatedHours: v.optional(HoursOrEmpty),
	actualHours: v.optional(HoursOrEmpty),
	assigneeIds: v.optional(AssigneeIdsSchema, []),
	parentNumber: v.optional(ParentSchema),
	categoryIds: v.optional(CategoryIdsSchema, []),
	milestoneId: v.optional(v.string()),
	customFields: v.optional(v.record(v.string(), v.unknown()))
});

const UpdateInput = v.object({
	title: v.optional(TitleSchema),
	typeId: v.optional(v.string()),
	resolution: v.optional(ResolutionOrEmpty),
	description: v.optional(DescriptionSchema),
	priority: v.optional(v.picklist(PRIORITIES)),
	startDate: v.optional(DateOrEmpty),
	dueDate: v.optional(DateOrEmpty),
	estimatedHours: v.optional(HoursOrEmpty),
	actualHours: v.optional(HoursOrEmpty),
	status: v.optional(StatusSchema),
	assigneeIds: v.optional(AssigneeIdsSchema),
	parentNumber: v.optional(ParentSchema),
	categoryIds: v.optional(CategoryIdsSchema),
	milestoneId: v.optional(v.string()),
	customFields: v.optional(v.record(v.string(), v.unknown()))
});

function invalid(field: string, msg: string): AppError {
	return new AppError('validation', msg, { [field]: [msg] });
}

function assertDateRange(start: string | null, due: string | null): void {
	if (start && due && start > due) {
		throw invalid('startDate', '開始日は期限日以前の日付にしてください');
	}
}

export function assertStatusIn(fields: FieldSets, key: string): void {
	if (!fields.statuses.some((s) => s.key === key)) {
		throw invalid('status', 'ステータスが見つかりません');
	}
}

function assertTypeIn(fields: FieldSets, id: string): void {
	if (!fields.typeIds.has(id)) throw invalid('typeId', '課題種別が見つかりません');
}

function assertCategoriesIn(fields: FieldSets, ids: string[]): void {
	if (ids.some((id) => !fields.categoryIds.has(id))) {
		throw invalid('categoryIds', 'カテゴリーが見つかりません');
	}
}

/** プロジェクトのカテゴリー順に並べる（存在しない ID は除く。検証は assertCategoriesIn で行う） */
const inCategoryOrder = (fields: FieldSets, ids: readonly string[]): string[] =>
	[...fields.categoryIds.keys()].filter((id) => ids.includes(id));

/**
 * categoryIds 列に書き込む値。書き込む時点でプロジェクトにあるカテゴリーだけを、渡した順で残す。
 * 検証（loadFieldSets）と書き込みの間にカテゴリーが削除されても、JSON 列には外部キーがないので ID が残ってしまうため
 */
export function categoryIdsValue(projectId: string, ids: readonly string[]): string[] | SQL {
	if (ids.length === 0) return [];
	return sql`(select json_group_array(value) from json_each(${JSON.stringify(ids)}) where value in (select ${category.id} from ${category} where ${category.projectId} = ${projectId}))`;
}

/**
 * 更新の値。categoryIds は categoryIdsValue で、customValues は変えたキーだけ json_patch で書く
 * （古い画面から保存しても、ほかの人が書いたほかの属性の値を消さない。null のキーは json_patch が消す）
 */
export function issueSetValues(projectId: string, patch: IssuePatch) {
	const { customValues, categoryIds, ...rest } = patch;
	return {
		...rest,
		...(categoryIds === undefined ? {} : { categoryIds: categoryIdsValue(projectId, categoryIds) }),
		...(customValues === undefined
			? {}
			: { customValues: sql`json_patch(${issue.customValues}, ${JSON.stringify(customValues)})` })
	};
}

/** カスタム属性の値のエラー（項目キーは customFields.<属性ID>） */
const invalidCustom = (id: string, msg: string) => invalid(`customFields.${id}`, msg);

const sameCustomValue = (a: CustomValue | undefined, b: CustomValue | undefined) =>
	Array.isArray(a) && Array.isArray(b) ? sameIds(a, b) : a === b;

/**
 * 入力の customFields を属性ごとに値にする。知らない属性 ID は 400。
 * 空は null（未設定）。順は fields.customFields の順
 */
function parseCustomInput(
	fields: FieldSets,
	input: Record<string, unknown>
): { def: CustomFieldDef; value: CustomValue | null }[] {
	for (const id of Object.keys(input)) {
		if (!fields.customFields.some((d) => d.id === id)) {
			throw invalidCustom(id, 'カスタム属性が見つかりません');
		}
	}
	const out: { def: CustomFieldDef; value: CustomValue | null }[] = [];
	for (const def of fields.customFields) {
		if (!Object.hasOwn(input, def.id)) continue;
		const r = parseCustomValue(def, input[def.id]);
		if (!r.ok) throw invalidCustom(def.id, r.message);
		out.push({ def, value: r.value });
	}
	return out;
}

/** 起票の customValues。出ない属性に値があれば 400、出る必須属性が空なら 400（出ない属性の空は無視） */
function createCustomValues(
	fields: FieldSets,
	typeId: string | null,
	input: Record<string, unknown> | undefined
): CustomValues {
	const given = new Map(parseCustomInput(fields, input ?? {}).map((e) => [e.def.id, e.value]));
	const out: CustomValues = {};
	for (const def of fields.customFields) {
		const value = given.get(def.id) ?? null;
		if (!appliesTo(def, typeId)) {
			if (value !== null) throw invalidCustom(def.id, 'この種別の課題には使えないカスタム属性です');
			continue;
		}
		if (value === null) {
			if (def.required) throw invalidCustom(def.id, `「${def.name}」を入力してください`);
			continue;
		}
		out[def.id] = value;
	}
	return out;
}

/**
 * 更新の customValues の差分（変わったキーだけ。null は未設定に戻す）。変えた後の種別で確かめる。
 * 必須は、値のある必須属性を空にするときだけ確かめる（種別の変更で新しく出た・後から必須にした属性は確かめない）
 */
function customValuesDelta(
	fields: FieldSets,
	cur: IssueRow,
	typeId: string | null,
	input: Record<string, unknown>
): CustomValuesPatch {
	const delta: CustomValuesPatch = {};
	// 比べる相手は画面・API に出ている値（選択肢の並べ替え・削除を反映したもの）。送られなかったキーは行に残る
	const shown = visibleCustomValues(fields.customFields, typeId, cur.customValues);
	for (const { def, value } of parseCustomInput(fields, input)) {
		const before = shown[def.id];
		if (!appliesTo(def, typeId)) {
			if (value !== null) throw invalidCustom(def.id, 'この種別の課題には使えないカスタム属性です');
			continue;
		}
		if (value === null) {
			if (before === undefined) continue;
			if (def.required) throw invalidCustom(def.id, `「${def.name}」を入力してください`);
			delta[def.id] = null;
		} else if (!sameCustomValue(before, value)) {
			delta[def.id] = value;
		}
	}
	return delta;
}

/** 新しく割り当てる場合に使う。完了済みのマイルストーンは割り当てられない。 */
function assertMilestoneIn(fields: FieldSets, id: string): void {
	if (!fields.milestoneIds.has(id)) throw invalid('milestoneId', 'マイルストーンが見つかりません');
	if (fields.completedMilestoneIds.has(id)) {
		throw invalid('milestoneId', '完了済みのマイルストーンは設定できません');
	}
}

function assertAssignableIn(fields: FieldSets, ids: string[]): void {
	if (ids.some((id) => !fields.assignable.has(id))) {
		throw invalid('assigneeIds', 'このユーザーは担当者にできません');
	}
}

/**
 * 親課題の番号を id に変える。'' は null。子課題は 1 階層までなので、子課題を親にはできない。
 * self は更新する課題（起票では undefined）
 */
function resolveParent(
	fields: FieldSets,
	number: number | '' | undefined,
	self?: IssueRow
): string | null | undefined {
	if (number === undefined) return undefined;
	if (number === '') return null;
	const p = fields.issuesByNumber.get(number);
	if (!p || p.deleted) throw invalid('parentNumber', '親課題が見つかりません');
	if (self && p.id === self.id) throw invalid('parentNumber', '自分自身は親課題にできません');
	if (self && p.id === self.parentId) return p.id;
	if (p.parentId) throw invalid('parentNumber', '子課題を親課題にはできません');
	if (self && fields.parentIds.has(self.id)) {
		throw invalid('parentNumber', '子課題がある課題は、ほかの課題の子課題にできません');
	}
	return p.id;
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((id, i) => id === b[i]);
/** 並び順を問わず同じ ID の集まりか（どちらも重複なし） */
const sameIdSet = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((id) => b.includes(id));

/** 起票の検証と権限チェック。プロジェクトが書き込み可能かは呼び出し側で確かめること。 */
export function prepareCreate(actor: Actor, fields: FieldSets, input: unknown): CreateValues {
	authorize(actor, 'issue:create');
	const data = parse(CreateInput, input);
	const { assigneeIds } = data;
	if (assigneeIds.length > 0) {
		authorize(actor, 'issue:assign');
		assertAssignableIn(fields, assigneeIds);
	}
	if (data.status !== INITIAL_STATUS) {
		authorize(actor, 'issue:changeStatus');
		assertStatusIn(fields, data.status);
	}
	const parentId = resolveParent(fields, data.parentNumber) ?? null;
	const typeId = emptyToNull(data.typeId) ?? null;
	if (typeId) assertTypeIn(fields, typeId);
	const startDate = emptyToNull(data.startDate) ?? null;
	const dueDate = emptyToNull(data.dueDate) ?? null;
	assertDateRange(startDate, dueDate);
	assertCategoriesIn(fields, data.categoryIds);
	const milestoneId = emptyToNull(data.milestoneId) ?? null;
	if (milestoneId) assertMilestoneIn(fields, milestoneId);
	return {
		id: uuidv7(),
		title: data.title,
		typeId,
		description: data.description,
		status: data.status,
		priority: data.priority,
		startDate,
		dueDate,
		estimatedHours: data.estimatedHours ?? null,
		actualHours: data.actualHours ?? null,
		assigneeIds,
		parentId,
		categoryIds: inCategoryOrder(fields, data.categoryIds),
		milestoneId,
		customValues: createCustomValues(fields, typeId, data.customFields),
		reporterId: actor.id
	};
}

/**
 * 更新の検証と権限チェック。未送信（undefined）の項目は変更しない。値が変わった項目だけ権限を確認する。
 * position は含めない（status が入っていれば呼び出し側で振る）。
 * プロジェクトが書き込み可能か、課題が削除済みでないかは呼び出し側で確かめること。
 */
export function preparePatch(
	actor: Actor,
	fields: FieldSets,
	cur: IssueRow,
	input: unknown
): IssuePatch {
	const data = parse(UpdateInput, input);
	const res = { reporterId: cur.reporterId };
	const patch: IssuePatch = {};

	const startDate = emptyToNull(data.startDate);
	const dueDate = emptyToNull(data.dueDate);
	const milestoneId = emptyToNull(data.milestoneId);
	const typeId = emptyToNull(data.typeId);
	const resolution = data.resolution === undefined ? undefined : data.resolution || null;
	if (data.title !== undefined && data.title !== cur.title) patch.title = data.title;
	if (typeId !== undefined && typeId !== cur.typeId) patch.typeId = typeId;
	if (resolution !== undefined && resolution !== cur.resolution) patch.resolution = resolution;
	if (data.description !== undefined && data.description !== cur.description)
		patch.description = data.description;
	if (data.priority !== undefined && data.priority !== cur.priority) patch.priority = data.priority;
	if (startDate !== undefined && startDate !== cur.startDate) patch.startDate = startDate;
	if (dueDate !== undefined && dueDate !== cur.dueDate) patch.dueDate = dueDate;
	const { estimatedHours, actualHours } = data;
	if (estimatedHours !== undefined && estimatedHours !== cur.estimatedHours)
		patch.estimatedHours = estimatedHours;
	if (actualHours !== undefined && actualHours !== cur.actualHours) patch.actualHours = actualHours;
	if (data.categoryIds !== undefined && !sameIdSet(data.categoryIds, cur.categoryIds))
		patch.categoryIds = data.categoryIds;
	if (milestoneId !== undefined && milestoneId !== cur.milestoneId) patch.milestoneId = milestoneId;
	const parentId = resolveParent(fields, data.parentNumber, cur);
	if (parentId !== undefined && parentId !== cur.parentId) patch.parentId = parentId;
	if (Object.keys(patch).length > 0) authorize(actor, 'issue:edit', res);
	if (patch.startDate !== undefined || patch.dueDate !== undefined) {
		assertDateRange(
			patch.startDate !== undefined ? patch.startDate : cur.startDate,
			patch.dueDate !== undefined ? patch.dueDate : cur.dueDate
		);
	}
	if (patch.typeId) assertTypeIn(fields, patch.typeId);
	if (patch.categoryIds) {
		assertCategoriesIn(fields, patch.categoryIds);
		patch.categoryIds = inCategoryOrder(fields, patch.categoryIds);
	}
	if (patch.milestoneId) assertMilestoneIn(fields, patch.milestoneId);

	if (data.customFields !== undefined) {
		// 種別も同時に変えるときは変えた後の種別で確かめる
		const delta = customValuesDelta(
			fields,
			cur,
			patch.typeId !== undefined ? patch.typeId : cur.typeId,
			data.customFields
		);
		if (Object.keys(delta).length > 0) {
			authorize(actor, 'issue:edit', res);
			patch.customValues = delta;
		}
	}

	if (data.status !== undefined && data.status !== cur.status) {
		authorize(actor, 'issue:changeStatus', res);
		assertStatusIn(fields, data.status);
		patch.status = data.status;
	}

	const ids = data.assigneeIds;
	if (ids !== undefined && !sameIds(ids, cur.assigneeIds)) {
		authorize(actor, 'issue:assign', res);
		// 無効化された人など、もう担当にできない人が元から担当なら外さずに残せる
		assertAssignableIn(
			fields,
			ids.filter((id) => !cur.assigneeIds.includes(id))
		);
		patch.assigneeIds = ids;
	}
	return patch;
}

/** 画面のまとめて操作で変えられる項目（件名・本文・親課題は変えない）。ほかのキーは 400 */
const BulkChangesInput = v.strictObject(
	{
		typeId: v.optional(v.string()),
		status: v.optional(StatusSchema),
		resolution: v.optional(ResolutionOrEmpty),
		priority: v.optional(v.picklist(PRIORITIES)),
		assigneeIds: v.optional(AssigneeIdsSchema),
		categoryIds: v.optional(CategoryIdsSchema),
		milestoneId: v.optional(v.string()),
		startDate: v.optional(DateOrEmpty),
		dueDate: v.optional(DateOrEmpty)
	},
	'変えられない項目が含まれています'
);

export type BulkChanges = v.InferOutput<typeof BulkChangesInput>;

/**
 * まとめて操作の変更の、全件で同じになる検証と権限（課題の値によらないもの）。ここで投げたら何も書かない。
 * 課題ごとの検証（日付の前後など）は課題ごとに preparePatch で行う
 */
export function prepareBulkChanges(actor: Actor, fields: FieldSets, input: unknown): BulkChanges {
	const data = parse(BulkChangesInput, input);
	const { status, assigneeIds, ...rest } = data;
	if (Object.values(rest).some((x) => x !== undefined)) authorize(actor, 'issue:edit');
	if (status !== undefined) {
		authorize(actor, 'issue:changeStatus');
		assertStatusIn(fields, status);
	}
	if (assigneeIds !== undefined) {
		authorize(actor, 'issue:assign');
		assertAssignableIn(fields, assigneeIds);
	}
	const typeId = emptyToNull(data.typeId);
	if (typeId) assertTypeIn(fields, typeId);
	if (data.categoryIds) assertCategoriesIn(fields, data.categoryIds);
	const milestoneId = emptyToNull(data.milestoneId);
	if (milestoneId) assertMilestoneIn(fields, milestoneId);
	const startDate = emptyToNull(data.startDate);
	const dueDate = emptyToNull(data.dueDate);
	if (startDate !== undefined && dueDate !== undefined) assertDateRange(startDate, dueDate);
	return data;
}

/**
 * 一括更新で、要素どうしの組み合わせによって子課題の子課題ができないか確かめる
 * （1 件ずつの検証は更新前の親子関係で行うため）
 */
export function assertOneLevel(
	fields: FieldSets,
	changes: { cur: IssueRow; patch: IssuePatch }[]
): void {
	const parentOf = new Map<string, string | null>();
	for (const [id, r] of fields.issuesById) if (!r.deleted) parentOf.set(id, r.parentId);
	for (const { cur, patch } of changes) {
		if (patch.parentId !== undefined) parentOf.set(cur.id, patch.parentId);
	}
	const parents = new Set([...parentOf.values()].filter(Boolean));
	for (const { cur, patch } of changes) {
		if (patch.parentId && (parentOf.get(patch.parentId) || parents.has(cur.id))) {
			throw invalid(
				'parentNumber',
				`子課題の子課題になる組み合わせがあります（#${cur.number}）。子課題は 1 階層までです`
			);
		}
	}
}

/**
 * 担当者を変える課題のうち、元の担当者で担当可能な人に含まれない（無効化・脱退した）人の名前を引く。
 * describeChanges の otherUsers に渡す。該当がなければ問い合わせない。
 */
export async function loadFormerAssigneeNames(
	db: DB,
	fields: FieldSets,
	changes: { cur: IssueRow; patch: IssuePatch }[]
): Promise<Map<string, string>> {
	const ids = new Set<string>();
	for (const { cur, patch } of changes) {
		if (patch.assigneeIds === undefined) continue;
		for (const id of cur.assigneeIds) if (!fields.assignable.has(id)) ids.add(id);
	}
	if (ids.size === 0) return new Map();
	const rows = await db
		.select({ id: user.id, name: user.name })
		.from(user)
		.where(inList(user.id, [...ids]));
	return new Map(rows.map((r) => [r.id, r.name]));
}

/** 変わった項目を、変更時点の表示名で書き出す（履歴に残すため） */
export function describeChanges(
	fields: FieldSets,
	cur: IssueRow,
	patch: IssuePatch,
	otherUsers: Map<string, string> = new Map()
): IssueChangeItem[] {
	// カンバンで同じ列の中を動かしたときは status が同じ値で来る
	const statusChanged = patch.status !== undefined && patch.status !== cur.status;
	const changes: IssueChangeItem[] = [];
	const add = (
		field: IssueChangeItem['field'],
		from: string | null | undefined,
		to: string | null | undefined
	) => changes.push({ field, from: from ?? null, to: to ?? null });
	const lookup = (m: Map<string, string>, id: string | null | undefined) =>
		id ? (m.get(id) ?? null) : null;
	const userNames = (ids: readonly string[]) =>
		ids.length === 0
			? null
			: ids.map((id) => lookup(fields.assignable, id) ?? lookup(otherUsers, id) ?? '—').join('、');
	const categoryNames = (ids: readonly string[]) =>
		inCategoryOrder(fields, ids)
			.map((id) => fields.categoryIds.get(id))
			.join('、') || null;
	const issueLabel = (id: string | null | undefined) => {
		const r = id ? fields.issuesById.get(id) : undefined;
		return r ? `#${r.number} ${r.title}` : null;
	};

	if (patch.title !== undefined) add('title', cur.title, patch.title);
	if (patch.description !== undefined) add('description', cur.description, patch.description);
	if (patch.typeId !== undefined)
		add('type', lookup(fields.typeIds, cur.typeId), lookup(fields.typeIds, patch.typeId));
	if (statusChanged) {
		const name = (k: string) => fields.statuses.find((st) => st.key === k)?.name ?? k;
		add('status', name(cur.status), name(patch.status!));
	}
	if (patch.resolution !== undefined)
		add(
			'resolution',
			cur.resolution && RESOLUTION_LABEL[cur.resolution],
			patch.resolution && RESOLUTION_LABEL[patch.resolution]
		);
	if (patch.priority !== undefined)
		add('priority', PRIORITY_LABEL[cur.priority], PRIORITY_LABEL[patch.priority]);
	if (patch.assigneeIds !== undefined)
		add('assignee', userNames(cur.assigneeIds), userNames(patch.assigneeIds));
	if (patch.parentId !== undefined)
		add('parent', issueLabel(cur.parentId), issueLabel(patch.parentId));
	if (patch.categoryIds !== undefined)
		add('category', categoryNames(cur.categoryIds), categoryNames(patch.categoryIds));
	if (patch.milestoneId !== undefined)
		add(
			'milestone',
			lookup(fields.milestoneIds, cur.milestoneId),
			lookup(fields.milestoneIds, patch.milestoneId)
		);
	if (patch.startDate !== undefined) add('startDate', cur.startDate, patch.startDate);
	if (patch.dueDate !== undefined) add('dueDate', cur.dueDate, patch.dueDate);
	const hours = (n: number | null | undefined) => (n == null ? null : `${n} 時間`);
	if (patch.estimatedHours !== undefined)
		add('estimatedHours', hours(cur.estimatedHours), hours(patch.estimatedHours));
	if (patch.actualHours !== undefined)
		add('actualHours', hours(cur.actualHours), hours(patch.actualHours));
	if (patch.customValues !== undefined) {
		for (const def of fields.customFields) {
			if (!Object.hasOwn(patch.customValues, def.id)) continue;
			changes.push({
				field: 'customField',
				customFieldId: def.id,
				label: def.name,
				from: customValueText(def, cur.customValues[def.id]),
				to: customValueText(def, patch.customValues[def.id] ?? undefined)
			});
		}
	}
	return changes;
}

/** 起票の通知に渡す出来事（1 件・一括で共通） */
export function createEventsOf(values: CreateValues): IssueEvent[] {
	return [
		{
			kind: 'issue_created',
			assigneeIds: values.assigneeIds ?? [],
			priority: values.priority ?? 'none',
			description: values.description
		}
	];
}

/** 更新の通知に渡す出来事（1 件・一括で共通）。通知に関わる変更がなければ空 */
export function updateEventsOf(cur: IssueRow, patch: IssuePatch): IssueEvent[] {
	const events: IssueEvent[] = [];
	const added = patch.assigneeIds?.filter((id) => !cur.assigneeIds.includes(id)) ?? [];
	if (added.length > 0) events.push({ kind: 'assignees_added', assigneeIds: added });
	if (patch.status !== undefined) {
		events.push({ kind: 'status_changed', from: cur.status, to: patch.status });
	}
	if (patch.description !== undefined) {
		events.push({
			kind: 'mentions_added',
			commentId: null,
			before: cur.description,
			after: patch.description
		});
	}
	return events;
}
