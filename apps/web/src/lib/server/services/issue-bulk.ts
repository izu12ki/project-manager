// 課題の一括起票・一括更新（API 用）。全件を検証してから 1 回の db.batch で書き込み、全件成功か全件失敗にする。
// DB への問い合わせ回数は件数によらず一定にする（Workers のサブリクエスト数の上限があるため）。
import { and, eq, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { BULK_EDIT_CHUNK, type BulkEditChunkResult } from '#lib/issue-bulk-edit.ts';
import type { IssueChangeItem } from '#lib/labels.ts';
import { inList, insertChunks } from '../db/limits';
import { generateNKeysBetween } from 'fractional-indexing';
import { uuidv7 } from 'uuidv7';
import * as v from 'valibot';
import { authorize, authorizeHeavy, authorizeHeavyRole } from '../authz';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { comment, issue, issueChange, project } from '../db/schema';
import { derivedId } from '../derived-id';
import { AppError } from '../errors';
import { notifyBulk, type IssueEvent } from '../notifications';
import { dispatchWebhooks } from '../webhooks/dispatch';
import { parse } from '../validation';
import { getHeavyOpsPolicy } from './instance-settings';
import { linkAttachmentsQuery } from './attachment-links';
import { toStoredChanges } from './description-diff';
import {
	assertOneLevel,
	categoryIdsValue,
	createEventsOf,
	describeChanges,
	loadBulkEditRows,
	loadFieldSets,
	updateEventsOf,
	issueSetValues,
	loadFormerAssigneeNames,
	prepareBulkChanges,
	prepareCreate,
	preparePatch,
	type FieldSets,
	type IssuePatch,
	type IssueRow
} from './issue-input';
import { assertWritable, forgetProject, requireProject } from './projects';
import { clearOwnWatchUnread } from './watch-unread';

export const BULK_MAX = 100;

const BulkInput = v.object(
	{
		items: v.pipe(
			v.array(v.unknown(), 'items は配列で指定してください'),
			v.minLength(1, '1 件以上指定してください'),
			v.maxLength(BULK_MAX, `1 回に ${BULK_MAX} 件までです`)
		)
	},
	'{ "items": [...] } の形で指定してください'
);

/**
 * 要素ごとに fn を呼び、入力エラーを items.<i>.<field> のキーに集めてからまとめて投げる。
 * 入力エラー以外（権限など）はその場で投げる。
 */
function collectItems<T>(items: unknown[], fn: (item: unknown, i: number) => T): T[] {
	const fields: Record<string, string[]> = {};
	let failed = 0;
	const out = items.map((item, i) => {
		try {
			return fn(item, i);
		} catch (e) {
			if (!(e instanceof AppError) || e.code !== 'validation') throw e;
			failed++;
			const entries = Object.entries(e.fields ?? {});
			if (entries.length === 0) fields[`items.${i}`] = [e.message];
			for (const [k, msgs] of entries) fields[`items.${i}.${k}`] = msgs;
			return undefined as T;
		}
	});
	if (failed > 0) {
		throw new AppError(
			'validation',
			`${failed} 件の課題に入力エラーがあります。何も書き込んでいません`,
			fields
		);
	}
	return out;
}

/** ステータスごとに、既存の末尾に続く position を要素の順に振る */
export async function tailPositions(
	db: DB,
	projectId: string,
	statuses: string[]
): Promise<(status: string) => string> {
	const counts = new Map<string, number>();
	for (const s of statuses) counts.set(s, (counts.get(s) ?? 0) + 1);
	const rows =
		counts.size === 0
			? []
			: await db
					.select({ status: issue.status, max: sql<string | null>`max(${issue.position})` })
					.from(issue)
					.where(and(eq(issue.projectId, projectId), inList(issue.status, [...counts.keys()])))
					.groupBy(issue.status);
	const max = new Map(rows.map((r) => [r.status, r.max]));
	const keys = new Map(
		[...counts].map(([s, n]) => [s, generateNKeysBetween(max.get(s) ?? null, null, n)])
	);
	return (status) => keys.get(status)!.shift()!;
}

/** Webhook で送る、課題ごとの変更（編集履歴と同じもの） */
type HookItem = { issueId: string; changes: IssueChangeItem[] };

/**
 * 一括の更新の書き込み（課題の更新・編集履歴・本文の添付の紐付け）を組み立てる。patch の position は呼び出し側で振っておく。
 * 一括 API と画面のまとめて操作の両方から使う
 */
async function updateStatements(
	ctx: AppContext,
	projectId: string,
	fields: FieldSets,
	changed: { cur: IssueRow; patch: IssuePatch }[],
	otherUsers: Map<string, string>
) {
	const stmts: BatchItem<'sqlite'>[] = [];
	const hookItems: HookItem[] = [];
	const changeRows: (typeof issueChange.$inferInsert)[] = [];
	// 同じ変更（position 以外）の課題は 1 つの update にまとめる（画面のまとめて操作ではふつう全件が同じ）。
	// 文が減るほど、組み立てと D1 に送る分の CPU 時間が減る。position は課題ごとに違うので、id → position の
	// JSON から引く（変数は 1 個）
	const groups = new Map<
		string,
		{ patch: IssuePatch; ids: string[]; positions: Record<string, string> }
	>();
	for (const { cur, patch } of changed) {
		const { position, ...rest } = patch;
		const signature = JSON.stringify(rest);
		let group = groups.get(signature);
		if (!group) groups.set(signature, (group = { patch: rest, ids: [], positions: {} }));
		group.ids.push(cur.id);
		if (position !== undefined) group.positions[cur.id] = position;
		const changes = describeChanges(fields, cur, patch, otherUsers);
		if (changes.length > 0) {
			hookItems.push({ issueId: cur.id, changes });
			// 履歴の行の本文は圧縮して別の列に入れる（Webhook に渡す hookItems は変えない）
			const stored = await toStoredChanges(changes);
			changeRows.push({
				id: uuidv7(),
				issueId: cur.id,
				actorId: ctx.actor.id,
				changes: stored.changes,
				descriptionDiff: stored.descriptionDiff ? Buffer.from(stored.descriptionDiff) : null
			});
		}
		if (patch.description !== undefined) {
			const link = linkAttachmentsQuery(ctx, { projectId, issueId: cur.id }, patch.description);
			if (link) stmts.push(link);
		}
	}
	for (const { patch, ids, positions } of groups.values()) {
		const set = issueSetValues(projectId, patch);
		const positioned =
			Object.keys(positions).length === 0
				? set
				: {
						...set,
						position: sql`(select value from json_each(${JSON.stringify(positions)}) where key = ${issue.id})`
					};
		stmts.push(ctx.db.update(issue).set(positioned).where(inList(issue.id, ids)));
	}
	for (const part of insertChunks(issueChange, changeRows)) {
		stmts.push(ctx.db.insert(issueChange).values(part));
	}
	return { stmts, hookItems };
}

function numberOf(item: unknown): number {
	const n = (item as { number?: unknown } | null)?.number;
	if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) {
		const msg = 'number に課題番号（1 以上の整数）を指定してください';
		throw new AppError('validation', msg, { number: [msg] });
	}
	return n;
}

export async function bulkCreateIssues(
	ctx: AppContext,
	key: string,
	input: unknown,
	opts: { dryRun: boolean }
): Promise<{ numbers: number[] }> {
	const p = await requireProject(ctx, key);
	assertWritable(p);
	const { items } = parse(BulkInput, input);
	const fields = await loadFieldSets(ctx.db, p.id);
	const values = collectItems(items, (item) => prepareCreate(ctx.actor, fields, item));
	if (opts.dryRun) return { numbers: [] };

	const positionOf = await tailPositions(
		ctx.db,
		p.id,
		values.map((val) => val.status)
	);
	const stmts = [];
	// 各要素について: 現在の nextIssueNumber を番号にして挿入し、その後 +1 する。バッチは 1 トランザクション。
	for (const val of values) {
		stmts.push(
			ctx.db.insert(issue).values({
				...val,
				categoryIds: categoryIdsValue(p.id, val.categoryIds ?? []),
				projectId: p.id,
				number: sql`(select ${project.nextIssueNumber} from ${project} where ${project.id} = ${p.id})`,
				position: positionOf(val.status)
			})
		);
		stmts.push(
			ctx.db
				.update(project)
				.set({ nextIssueNumber: sql`${project.nextIssueNumber} + 1` })
				.where(eq(project.id, p.id))
		);
		const link = linkAttachmentsQuery(ctx, { projectId: p.id, issueId: val.id }, val.description);
		if (link) stmts.push(link);
	}
	const ids = values.map((val) => val.id);
	const select = ctx.db
		.select({ id: issue.id, number: issue.number })
		.from(issue)
		.where(inList(issue.id, ids));
	// 振られた番号はバッチ末尾の select で引く（往復を増やさない）
	const [first, ...rest] = stmts;
	const results = await ctx.db.batch([first, ...rest, select]);
	forgetProject(ctx, key); // nextIssueNumber が変わった
	const rows = results[results.length - 1] as { id: string; number: number }[];
	const numberById = new Map(rows.map((r) => [r.id, r.number]));
	await notifyBulk(ctx, {
		project: p,
		items: values.map((val) => ({
			issue: { id: val.id, number: numberById.get(val.id)!, title: val.title },
			events: createEventsOf(val)
		}))
	});
	dispatchWebhooks(ctx, p, { kind: 'issues_bulk_created', issueIds: ids });
	return { numbers: ids.map((id) => numberById.get(id)!) };
}

export async function bulkUpdateIssues(
	ctx: AppContext,
	key: string,
	input: unknown,
	opts: { dryRun: boolean }
): Promise<{ numbers: number[] }> {
	const p = await requireProject(ctx, key);
	assertWritable(p);
	const { items } = parse(BulkInput, input);
	const requested = items.map((item) => {
		try {
			return numberOf(item);
		} catch {
			return null;
		}
	});
	const wanted = [...new Set(requested.filter((n): n is number => n !== null))];
	const [fields, rows] = await Promise.all([
		loadFieldSets(ctx.db, p.id),
		ctx.db
			.select()
			.from(issue)
			.where(and(eq(issue.projectId, p.id), inList(issue.number, wanted)))
	]);
	const byNumber = new Map(rows.map((r) => [r.number, r]));
	const seen = new Set<number>();
	const targets = collectItems(items, (item) => {
		const number = numberOf(item);
		const numberError = (msg: string) =>
			new AppError('validation', msg, { number: [`${msg}（number: ${number}）`] });
		if (seen.has(number)) throw numberError('同じ課題が複数回指定されています');
		seen.add(number);
		const cur = byNumber.get(number);
		if (!cur) throw numberError('課題が見つかりません');
		if (cur.deletedAt) throw numberError('削除された課題は変更できません');
		const { number: _, ...rest } = item as Record<string, unknown>;
		void _;
		return { cur, patch: preparePatch(ctx.actor, fields, cur, rest) };
	});
	assertOneLevel(fields, targets);
	const numbers = targets.map((t) => t.cur.number);
	if (opts.dryRun) return { numbers: [] };

	const changed = targets.filter((t) => Object.keys(t.patch).length > 0);
	if (changed.length === 0) return { numbers };
	const [positionOf, otherUsers] = await Promise.all([
		tailPositions(
			ctx.db,
			p.id,
			changed.flatMap((t) => (t.patch.status !== undefined ? [t.patch.status] : []))
		),
		loadFormerAssigneeNames(ctx.db, fields, changed)
	]);
	for (const { patch } of changed) {
		if (patch.status !== undefined) patch.position = positionOf(patch.status);
	}
	const { stmts, hookItems } = await updateStatements(ctx, p.id, fields, changed, otherUsers);
	// 自分の更新では、自分のウォッチを未読にしない（トリガーが立てた分を外す）
	stmts.push(
		clearOwnWatchUnread(
			ctx,
			changed.map((t) => t.cur.id)
		)
	);
	const [first, ...rest] = stmts;
	await ctx.db.batch([first, ...rest]);
	await notifyBulk(ctx, {
		project: p,
		items: changed.map(({ cur, patch }) => ({
			issue: { id: cur.id, number: cur.number, title: patch.title ?? cur.title },
			events: updateEventsOf(cur, patch)
		}))
	});
	if (hookItems.length > 0)
		dispatchWebhooks(ctx, p, { kind: 'issues_bulk_updated', items: hookItems });
	return { numbers };
}

const BulkEditInput = v.object({
	opId: v.pipe(v.string(), v.uuid('操作 ID が正しくありません')),
	numbers: v.pipe(
		v.array(v.pipe(v.number(), v.integer(), v.minValue(1)), '課題番号の配列で指定してください'),
		v.minLength(1, '1 件以上指定してください'),
		v.maxLength(BULK_EDIT_CHUNK, `1 回に ${BULK_EDIT_CHUNK} 件までです`),
		v.check((ns) => new Set(ns).size === ns.length, '同じ課題が複数回指定されています')
	),
	changes: v.unknown(),
	comment: v.optional(
		v.pipe(v.string(), v.trim(), v.maxLength(20_000, 'コメントは20,000文字以内で入力してください'))
	)
});

/** 画面のまとめて操作の 1 回分の結果。done は書けた（すでに同じ値だった課題も含む）課題の番号 */
export type BulkEditResult = BulkEditChunkResult;

/**
 * 課題一覧のまとめて操作（ブラウザが BULK_EDIT_CHUNK 件ずつ呼ぶ）。同じ変更とコメントを番号の課題に当てる。
 * 全件で同じになるエラー（権限・担当にできない人など）は投げて何も書かない。課題ごとのエラー（削除済み・日付の前後など）は
 * その課題だけ飛ばして skipped に入れる。コメントの ID は操作 ID と課題番号から決め、送り直しても二重に付けない。
 * 通知は操作 ID で受け取る人ごとに 1 件にまとめる。プロジェクトの全課題は読まない
 */
export async function bulkEditIssues(
	ctx: AppContext,
	key: string,
	input: unknown
): Promise<BulkEditResult> {
	// 閲覧者は設定によらず使えないので、課題と設定を読む前に断る
	authorizeHeavyRole(ctx.actor, 'bulkEdit');
	const { opId, numbers, changes, comment: text } = parse(BulkEditInput, input);
	const body = text || undefined;
	const rawStatus = (changes as { status?: unknown } | null)?.status;
	const commentIdOf = new Map<number, string>();
	if (body) {
		for (const n of numbers) commentIdOf.set(n, await derivedId('bulk-comment', opId, key, `${n}`));
	}
	// 設定は課題の読み取りと同じ往復で読む（どちらも同じ tick に ctx.readBatch へ出す）
	const [{ project: p, fields, rows, tail, existingCommentIds, commenters, hooks }, policy] =
		await Promise.all([
			loadBulkEditRows(ctx, key, numbers, {
				status: typeof rawStatus === 'string' && rawStatus !== '' ? rawStatus : undefined,
				commentIds: [...commentIdOf.values()]
			}),
			getHeavyOpsPolicy(ctx)
		]);
	authorizeHeavy(ctx.actor, 'bulkEdit', policy);
	assertWritable(p);
	const bulk = prepareBulkChanges(ctx.actor, fields, changes);
	if (body) authorize(ctx.actor, 'comment:create');
	if (!body && Object.values(bulk).every((x) => x === undefined)) {
		throw new AppError('validation', '変える項目かコメントを入力してください');
	}

	const byNumber = new Map(rows.map((r) => [r.number, r]));
	const skipped: BulkEditResult['skipped'] = [];
	const targets: { cur: IssueRow; patch: IssuePatch; commentId?: string }[] = [];
	for (const number of numbers) {
		const cur = byNumber.get(number);
		if (!cur) {
			skipped.push({ number, message: '課題が見つかりません' });
			continue;
		}
		if (cur.deletedAt) {
			skipped.push({ number, message: '削除されています' });
			continue;
		}
		let patch: IssuePatch;
		try {
			patch = preparePatch(ctx.actor, fields, cur, bulk);
		} catch (e) {
			if (!(e instanceof AppError) || e.code !== 'validation') throw e;
			skipped.push({ number, message: e.message });
			continue;
		}
		const id = commentIdOf.get(number);
		targets.push({ cur, patch, commentId: id && !existingCommentIds.has(id) ? id : undefined });
	}
	const done = targets.map((t) => t.cur.number);
	const changed = targets.filter((t) => Object.keys(t.patch).length > 0);
	const commented = targets.filter((t) => t.commentId);
	if (changed.length === 0 && commented.length === 0) return { done, skipped };

	// ステータスを変えた課題は、その列の末尾に番号の順で並べる
	const moving = changed
		.filter((t) => t.patch.status !== undefined)
		.sort((a, b) => a.cur.number - b.cur.number);
	const positions = generateNKeysBetween(tail, null, moving.length);
	moving.forEach((t, i) => (t.patch.position = positions[i]));
	const otherUsers = await loadFormerAssigneeNames(ctx.db, fields, changed);
	const { stmts, hookItems } = await updateStatements(ctx, p.id, fields, changed, otherUsers);
	const now = new Date();
	const commentRows = commented.map((t) => ({
		id: t.commentId!,
		issueId: t.cur.id,
		authorId: ctx.actor.id,
		body: body!,
		createdAt: now,
		updatedAt: now
	}));
	for (const part of insertChunks(comment, commentRows)) {
		stmts.push(ctx.db.insert(comment).values(part).onConflictDoNothing());
	}
	// 項目を変えない課題も、コメントを付けたら更新日時を進める（1 件のコメントと同じ）
	const touched = commented.filter((t) => Object.keys(t.patch).length === 0).map((t) => t.cur.id);
	if (touched.length > 0) {
		stmts.push(ctx.db.update(issue).set({ updatedAt: now }).where(inList(issue.id, touched)));
	}
	const written = targets.filter((t) => Object.keys(t.patch).length > 0 || t.commentId);
	// 自分の更新では、自分のウォッチを未読にしない（トリガーが立てた分を外す）
	stmts.push(
		clearOwnWatchUnread(
			ctx,
			written.map((t) => t.cur.id)
		)
	);
	const [first, ...rest] = stmts;
	await ctx.db.batch([first, ...rest]);

	// 受け取り手は書き込みの前に読んだ行から決める（担当者は書き込んだ後の値）。読み直さない
	const participants = new Map(
		written.map(({ cur, patch }) => [
			cur.id,
			{
				reporterId: cur.reporterId,
				assigneeIds: patch.assigneeIds ?? cur.assigneeIds,
				commenterIds: commenters.filter((c) => c.issueId === cur.id).map((c) => c.id)
			}
		])
	);
	await notifyBulk(ctx, {
		project: p,
		opId,
		preloaded: { participants, receiverIds: new Set(fields.assignable.keys()) },
		items: written.map(({ cur, patch, commentId }) => ({
			issue: { id: cur.id, number: cur.number, title: cur.title },
			events: [
				...updateEventsOf(cur, patch),
				...(commentId ? [{ kind: 'commented', commentId, body: body! } satisfies IssueEvent] : [])
			]
		}))
	});
	const changesOf = new Map(hookItems.map((h) => [h.issueId, h.changes]));
	const items = written
		.filter((t) => changesOf.has(t.cur.id) || t.commentId)
		.map((t) => ({
			issueId: t.cur.id,
			changes: changesOf.get(t.cur.id) ?? [],
			...(t.commentId ? { commentId: t.commentId } : {})
		}));
	if (items.length > 0) {
		dispatchWebhooks(
			ctx,
			p,
			{
				kind: 'issues_bulk_updated',
				items,
				...(commented.length > 0 ? { comment: { body: body!, createdAt: now } } : {})
			},
			hooks
		);
	}
	return { done, skipped };
}
