import * as v from 'valibot';
import {
	DUE_KINDS,
	FILTER_PARAMS,
	FILTER_VALUES_MAX,
	isYmd,
	parseListFilters,
	type DueKind,
	type ListFilters
} from '#lib/issue-filters.ts';
import { visibleCustomValues, type CustomFieldDef, type CustomValues } from '#lib/custom-fields.ts';
import { PRIORITIES, todayJst, type Priority } from '#lib/labels.ts';
import { AppError } from '../errors';
import { parse } from '../validation';
import { apiUser } from '../api';
import type { AppContext } from '../context';
import { getCommentRows } from './comments';
import { DEFAULT_ISSUE_SORT } from '#lib/issue-sort.ts';
import {
	listFilterConds,
	getIssue,
	issueListQuery,
	readsByPerson,
	sortOrder,
	toIssueListItems
} from './issues';
import { countQuery, onlyStatusFilter, pageIdsCond, statusCountQuery } from './issue-list';
import { customFieldsQuery, listCustomFields, toCustomFieldDef } from './custom-fields';
import { cachedByKey, checkProjectAccess, ofProject, projectAccessRead } from './project-access';
import { listIssueTypes, listMilestones, listCategories, listStatuses } from './issue-fields';
import { listProjects, requireProject, type ProjectRow } from './projects';
import { assignableUsersRead, toAssignable } from './assignable-cache';

export const projectUrl = (ctx: AppContext, key: string) =>
	`${ctx.baseUrl.replace(/\/$/, '')}/projects/${key}`;

function summary(ctx: AppContext, p: ProjectRow) {
	return { key: p.key, name: p.name, archived: !!p.archivedAt, url: projectUrl(ctx, p.key) };
}

export async function listProjectSummaries(ctx: AppContext) {
	return (await listProjects(ctx)).map((p) => summary(ctx, p));
}

export async function getProjectDetail(ctx: AppContext, key: string) {
	const p = await requireProject(ctx, key);
	const [statuses, types, categories, milestones, members, customFields] = await Promise.all([
		listStatuses(ctx, key),
		listIssueTypes(ctx, key),
		listCategories(ctx, key),
		listMilestones(ctx, key),
		ctx.readBatch([assignableUsersRead(ctx.db, p.key)]).then(([rows]) => toAssignable(rows)),
		listCustomFields(ctx, key)
	]);
	return {
		...summary(ctx, p),
		description: p.description,
		timelineUrl: `${projectUrl(ctx, p.key)}/timeline`,
		statuses: statuses.map((s) => ({ key: s.key, name: s.name })),
		types: types.map((t) => ({ id: t.id, name: t.name })),
		categories: categories.map((c) => ({ id: c.id, name: c.name })),
		milestones: milestones.map((m) => ({
			id: m.id,
			name: m.name,
			releaseDate: m.releaseDate,
			completed: !!m.completedAt
		})),
		members: members.map(apiUser),
		// type は CustomFieldType の名前のまま
		customFields: customFields.map((f) => ({
			id: f.id,
			name: f.name,
			type: f.type,
			description: f.description,
			required: f.required,
			issueTypeIds: f.issueTypeIds,
			items: f.items.map((it) => ({ id: it.id, name: it.name }))
		}))
	};
}

export type ApiIssue = {
	key: string;
	number: number;
	title: string;
	typeId: string | null;
	status: string;
	resolution: string | null;
	priority: string;
	assignees: { id: string; name: string }[];
	parentNumber: number | null;
	startDate: string | null;
	dueDate: string | null;
	estimatedHours: number | null;
	actualHours: number | null;
	categoryIds: string[];
	milestoneId: string | null;
	/** 属性 ID → 値。この種別の課題に出す属性だけ（消した属性・選択肢は出ない） */
	customFields: CustomValues;
	url: string;
	updatedAt: string;
};

type IssueSource = {
	number: number;
	title: string;
	typeId: string | null;
	status: string;
	resolution: string | null;
	priority: string;
	assignees: { id: string; name: string }[];
	parentNumber: number | null;
	startDate: string | null;
	dueDate: string | null;
	estimatedHours: number | null;
	actualHours: number | null;
	categoryIds: string[];
	milestoneId: string | null;
	customValues: CustomValues;
	updatedAt: Date;
};

export function apiIssue(
	ctx: AppContext,
	projectKey: string,
	i: IssueSource,
	defs: CustomFieldDef[]
): ApiIssue {
	return {
		key: `${projectKey}-${i.number}`,
		number: i.number,
		title: i.title,
		typeId: i.typeId,
		status: i.status,
		resolution: i.resolution,
		priority: i.priority,
		assignees: i.assignees.map(apiUser),
		parentNumber: i.parentNumber,
		startDate: i.startDate,
		dueDate: i.dueDate,
		estimatedHours: i.estimatedHours,
		actualHours: i.actualHours,
		categoryIds: i.categoryIds,
		milestoneId: i.milestoneId,
		customFields: visibleCustomValues(defs, i.typeId, i.customValues),
		url: `${projectUrl(ctx, projectKey)}/issues/${i.number}`,
		updatedAt: i.updatedAt.toISOString()
	};
}

const intParam = (min: number, max: number, msg: string) =>
	v.optional(
		v.pipe(
			v.string(),
			v.regex(/^\d+$/, msg),
			v.transform(Number),
			v.minValue(min, msg),
			v.maxValue(max, msg)
		)
	);

const ListQuery = v.object({
	limit: intParam(1, 500, 'limit は 1〜500 の整数で指定してください'),
	offset: intParam(0, Number.MAX_SAFE_INTEGER, 'offset は 0 以上の整数で指定してください')
});

/** 複数の値を取る API のクエリ（同じ名前の繰り返し） */
const MULTI_PARAMS = ['status', 'priority', ...Object.values(FILTER_PARAMS.api)];

/**
 * API の一覧の絞り込み。画面と違い、不正な値は捨てずに 400（validation）にする。
 * 空の値（`priority=` など）は、どの項目も指定しなかったのと同じに扱う（parseListFilters と同じ）。
 * 通れば parseListFilters と同じ（ステータスの既定はすべて）。today は 'YYYY-MM-DD'（JST）
 */
export function parseApiListFilters(query: URLSearchParams, today: string): ListFilters {
	const fail = (message: string): never => {
		throw new AppError('validation', message);
	};
	const values = (name: string) => query.getAll(name).filter(Boolean);
	for (const name of MULTI_PARAMS)
		if (values(name).length > FILTER_VALUES_MAX)
			fail(`${name} は ${FILTER_VALUES_MAX} 個まで指定できます`);
	if (values('priority').some((p) => !PRIORITIES.includes(p as Priority)))
		fail(`priority は ${PRIORITIES.join('・')} のいずれかで指定してください`);
	const due = query.get('due');
	if (due && !DUE_KINDS.includes(due as DueKind))
		fail(`due は ${DUE_KINDS.join('・')} のいずれかで指定してください`);
	const dates = ['dueFrom', 'dueTo'].map((n) => query.get(n)).filter((d): d is string => !!d);
	if (dates.some((d) => !isYmd(d))) fail('dueFrom・dueTo は YYYY-MM-DD の日付で指定してください');
	if (dates.length > 0 && due && due !== 'range')
		fail('dueFrom・dueTo は due=range のときだけ指定できます');
	return parseListFilters(query, today, 'api');
}

/**
 * API の課題一覧。そのページの分と件数だけを、プロジェクトの確認と合わせて 1 回の batch（D1 への 1 往復）で読む。
 * 全件を読んでから切り出すと、課題の多いプロジェクトで 1 回ごとの D1 の読み取りと CPU 時間が課題の数だけ増えるため
 */
export async function listApiIssues(ctx: AppContext, key: string, query: URLSearchParams) {
	const { limit = 100, offset = 0 } = parse(ListQuery, {
		limit: query.get('limit') ?? undefined,
		offset: query.get('offset') ?? undefined
	});
	const filters = parseApiListFilters(query, todayJst());
	const { db } = ctx;
	const where = listFilterConds(key, ofProject(db, key), filters);
	const order = sortOrder(DEFAULT_ISSUE_SORT);
	const [access, rows, [{ total }], fieldRows] = await ctx.readBatch([
		projectAccessRead(ctx, key),
		// 人の索引から読むときは、1 ページ分の ID を先に選ぶ（課題一覧の listPageQuery と同じ）
		readsByPerson(filters)
			? issueListQuery(db, pageIdsCond(db, where, order, { limit, offset }), order)
			: issueListQuery(db, where, order).limit(limit).offset(offset),
		onlyStatusFilter(filters)
			? statusCountQuery(db, ofProject(db, key), filters.statuses)
			: countQuery(db, where),
		cachedByKey(customFieldsQuery)(db, key)
	]);
	const p = checkProjectAccess(ctx, access);
	const defs = fieldRows.map(toCustomFieldDef);
	return {
		items: toIssueListItems(rows).map((r) => apiIssue(ctx, p.key, r, defs)),
		total,
		limit,
		offset
	};
}

export async function getApiIssue(
	ctx: AppContext,
	key: string,
	number: number
): Promise<ApiIssue & { description: string }> {
	const [{ project: p, issue: i }, defs] = await Promise.all([
		getIssue(ctx, key, number),
		listCustomFields(ctx, key)
	]);
	if (i.deletedAt) throw new AppError('not_found', '課題が見つかりません');
	return apiIssueDetail(ctx, p.key, i, defs);
}

/** getIssue の課題を API の課題の形（description を含む）に。削除した課題も変換する（Webhook の issue_deleted） */
export function apiIssueDetail(
	ctx: AppContext,
	projectKey: string,
	i: Awaited<ReturnType<typeof getIssue>>['issue'],
	defs: CustomFieldDef[]
): ApiIssue & { description: string } {
	return {
		...apiIssue(ctx, projectKey, { ...i, parentNumber: i.parent?.number ?? null }, defs),
		description: i.description
	};
}

export type ApiComment = {
	id: string;
	author: { id: string; name: string };
	body: string;
	createdAt: string;
	updatedAt: string;
	url: string;
	reactions: { emoji: string; users: { id: string; name: string }[] }[];
};

/** 課題のコメント（古い順）。削除した課題は課題の取得と同じく 404 */
async function apiComments(ctx: AppContext, key: string, number: number): Promise<ApiComment[]> {
	const { project: p, issue, comments } = await getCommentRows(ctx, key, number);
	if (issue.deletedAt) throw new AppError('not_found', '課題が見つかりません');
	const issueUrl = `${projectUrl(ctx, p.key)}/issues/${number}`;
	return comments.map((c) => ({
		id: c.id,
		author: apiUser({ id: c.authorId, name: c.authorName }),
		body: c.body,
		createdAt: c.createdAt.toISOString(),
		updatedAt: c.updatedAt.toISOString(),
		url: `${issueUrl}#comment-${c.id}`,
		reactions: c.reactions.map((r) => ({ emoji: r.emoji, users: r.users.map(apiUser) }))
	}));
}

export async function listApiComments(
	ctx: AppContext,
	key: string,
	number: number,
	query: URLSearchParams
) {
	const { limit = 100, offset = 0 } = parse(ListQuery, {
		limit: query.get('limit') ?? undefined,
		offset: query.get('offset') ?? undefined
	});
	const all = await apiComments(ctx, key, number);
	return { items: all.slice(offset, offset + limit), total: all.length, limit, offset };
}

export async function getApiComment(
	ctx: AppContext,
	key: string,
	number: number,
	id: string
): Promise<ApiComment> {
	const c = (await apiComments(ctx, key, number)).find((x) => x.id === id);
	if (!c) throw new AppError('not_found', 'コメントが見つかりません');
	return c;
}

const CREATE_KEYS = [
	'title',
	'description',
	'typeId',
	'status',
	'priority',
	'assigneeIds',
	'parentNumber',
	'startDate',
	'dueDate',
	'estimatedHours',
	'actualHours',
	'categoryIds',
	'milestoneId',
	'customFields'
];
// resolution は起票では受け付けない（起票時は未完了のため）
const ALLOWED_KEYS = {
	create: CREATE_KEYS,
	update: [...CREATE_KEYS, 'resolution'],
	bulkUpdate: [...CREATE_KEYS, 'resolution', 'number'],
	comment: ['body']
} as const;
export type ApiInputKind = keyof typeof ALLOWED_KEYS;

const isRecord = (x: unknown): x is Record<string, unknown> =>
	typeof x === 'object' && x !== null && !Array.isArray(x);

const UNKNOWN_MSG = '不明な項目です';

function unknownKeys(body: Record<string, unknown>, kind: ApiInputKind): string[] {
	const allowed: readonly string[] = ALLOWED_KEYS[kind];
	return Object.keys(body).filter((k) => !allowed.includes(k));
}

/** API の null（クリア）をサービス層の空文字に変える。undefined のキーは落とす */
function convert(body: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(body)
			.filter(([, val]) => val !== undefined)
			.map(([k, val]) => [k, val === null ? '' : val])
	);
}

/** 単発の本文を検証用に変換する。許可リスト外のキーは 400 */
export function toServiceInput(body: unknown, kind: Exclude<ApiInputKind, 'bulkUpdate'>): unknown {
	if (!isRecord(body)) return body;
	const unknown = unknownKeys(body, kind);
	if (unknown.length > 0) {
		throw new AppError(
			'validation',
			`不明な項目があります: ${unknown.join(', ')}`,
			Object.fromEntries(unknown.map((k) => [k, [UNKNOWN_MSG]]))
		);
	}
	return convert(body);
}

/** 一括の本文を変換する。全要素の不明キーを集めてからまとめて 400 にする */
export function toBulkServiceInput(body: unknown, kind: 'create' | 'bulkUpdate'): unknown {
	if (!isRecord(body)) return body;
	const fields: Record<string, string[]> = {};
	for (const k of Object.keys(body)) if (k !== 'items') fields[k] = [UNKNOWN_MSG];
	const items = body.items;
	const converted = Array.isArray(items)
		? items.map((item, i) => {
				if (!isRecord(item)) return item;
				for (const k of unknownKeys(item, kind)) fields[`items.${i}.${k}`] = [UNKNOWN_MSG];
				return convert(item);
			})
		: items;
	const names = Object.keys(fields);
	if (names.length > 0) {
		throw new AppError('validation', `不明な項目があります: ${names.join(', ')}`, fields);
	}
	return { ...body, items: converted };
}
