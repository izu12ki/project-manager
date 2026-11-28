// 課題のウォッチ（Backlog のウォッチ）。通知は出さず、「ウォッチ中」の一覧の未読で知らせる。
// 未読は issue の UPDATE のトリガーが立てる（db/schema.ts の watch）
import { and, asc, count, desc, eq, isNull, sql, type Placeholder, type SQL } from 'drizzle-orm';
import type { SQLiteSelect } from 'drizzle-orm/sqlite-core';
import * as v from 'valibot';
import type { ColorName } from '#lib/labels.ts';
import { ISSUE_PAGE_SIZE } from '#lib/pagination.ts';
import { authorize } from '../authz';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { cachedRead } from '../db/cached-read';
import { inList } from '../db/limits';
import { issue, issueStatus, project, projectMember, watch } from '../db/schema';
import { AppError } from '../errors';
import { parse } from '../validation';
import {
	assertNotDeleted,
	issueStateQuery,
	selectIssueListView,
	toIssueListViewItems
} from './issues';
import { checkProjectAccess, ofProject, projectAccessRead } from './project-access';
import { assertWritable } from './projects';

export const WATCH_NOTE_MAX = 200;

/** 未読だけのウォッチ。部分索引 watch_unread_idx を使えるよう、リテラルで書く（バインド変数にしない） */
const isUnread = sql`${watch.unread} = 1`;

/** プロジェクトへのアクセスと課題（ID・削除日時）を 1 往復で確かめる */
async function loadTarget(ctx: AppContext, key: string, number: number) {
	const [access, [target]] = await ctx.readBatch([
		projectAccessRead(ctx, key),
		issueStateQuery(ctx.db, ofProject(ctx.db, key), number)
	]);
	const p = checkProjectAccess(ctx, access);
	if (!target) throw new AppError('not_found', '課題が見つかりません');
	return { project: p, issue: target };
}

/** 付けた直後は既読。付けてあれば何もしない（未読とメモはそのまま） */
export async function watchIssue(ctx: AppContext, key: string, number: number): Promise<void> {
	authorize(ctx.actor, 'issue:watch');
	const { project: p, issue: target } = await loadTarget(ctx, key, number);
	assertWritable(p);
	assertNotDeleted(target);
	await ctx.db
		.insert(watch)
		.values({ userId: ctx.actor.id, issueId: target.id })
		.onConflictDoNothing();
}

/** アーカイブしたプロジェクトや削除した課題でも外せる。付けていなくても成功する */
export async function unwatchIssue(ctx: AppContext, key: string, number: number): Promise<void> {
	authorize(ctx.actor, 'issue:watch');
	const { issue: target } = await loadTarget(ctx, key, number);
	await ctx.db
		.delete(watch)
		.where(and(eq(watch.userId, ctx.actor.id), eq(watch.issueId, target.id)));
}

const NoteInput = v.object({
	note: v.pipe(
		v.string(),
		v.trim(),
		v.maxLength(WATCH_NOTE_MAX, `メモは ${WATCH_NOTE_MAX} 文字以内で入力してください`)
	)
});

export async function updateWatchNote(
	ctx: AppContext,
	key: string,
	number: number,
	input: unknown
): Promise<void> {
	authorize(ctx.actor, 'issue:watch');
	const { note } = parse(NoteInput, input);
	const { issue: target } = await loadTarget(ctx, key, number);
	const updated = await ctx.db
		.update(watch)
		.set({ note })
		.where(and(eq(watch.userId, ctx.actor.id), eq(watch.issueId, target.id)))
		.returning({ issueId: watch.issueId });
	if (updated.length === 0) throw new AppError('not_found', 'ウォッチしていない課題です');
}

/** 自分が見られるプロジェクト（管理者はすべて、ほかは参加しているもの）のうち、アーカイブしていないもの */
function visibleProjectIds(db: DB, admin: boolean, actorId: string | Placeholder) {
	return admin
		? db.select({ id: project.id }).from(project).where(isNull(project.archivedAt))
		: db
				.select({ id: projectMember.projectId })
				.from(projectMember)
				.innerJoin(project, eq(project.id, projectMember.projectId))
				.where(and(eq(projectMember.userId, actorId), isNull(project.archivedAt)));
}

/** 自分のウォッチのうち、見える課題（削除していない、見られるプロジェクトの課題）の条件 */
function visibleWatch(db: DB, admin: boolean, actorId: string | Placeholder): SQL {
	return and(
		eq(watch.userId, actorId),
		isNull(issue.deletedAt),
		inList(issue.projectId, visibleProjectIds(db, admin, actorId))
	)!;
}

export interface WatchFilters {
	/** 未読だけ */
	unread?: boolean;
}

/**
 * ウォッチしている課題の 1 ページ分（ISSUE_PAGE_SIZE 件）と総数。課題の更新の新しい順（Backlog の既定）。
 * 1 ページ分の ID を選んでから行に出す列を引く（services/my-issues.ts と同じ）
 */
export async function listWatches(ctx: AppContext, filters: WatchFilters, page = 1) {
	const { db } = ctx;
	const cond = and(
		visibleWatch(db, ctx.actor.role === 'admin', ctx.actor.id),
		filters.unread ? isUnread : undefined
	);
	const mine = <Q extends SQLiteSelect>(q: Q) =>
		q.innerJoin(watch, eq(watch.issueId, issue.id)).where(cond);
	const order = [desc(issue.updatedAt), asc(issue.id)];
	const shown = mine(db.select({ id: issue.id }).from(issue).$dynamic())
		.orderBy(...order)
		.limit(ISSUE_PAGE_SIZE)
		.offset((page - 1) * ISSUE_PAGE_SIZE);
	const [rows, [{ total }]] = await ctx.readBatch([
		selectIssueListView(db, {
			projectKey: sql<string>`${project.key}`.as('project_key'),
			projectName: sql<string>`${project.name}`.as('project_name'),
			statusName: sql<string | null>`${issueStatus.name}`.as('status_name'),
			statusColor: sql<ColorName | null>`${issueStatus.color}`.as('status_color'),
			note: watch.note,
			unread: watch.unread
		})
			.innerJoin(project, eq(project.id, issue.projectId))
			.leftJoin(
				issueStatus,
				and(eq(issueStatus.projectId, issue.projectId), eq(issueStatus.key, issue.status))
			)
			.innerJoin(watch, and(eq(watch.issueId, issue.id), eq(watch.userId, ctx.actor.id)))
			.where(inList(issue.id, shown))
			.orderBy(...order),
		mine(
			db
				.select({ total: sql<number>`count(*)`.as('watch_total') })
				.from(issue)
				.$dynamic()
		)
	]);
	return { items: toIssueListViewItems(rows), total };
}

export type WatchItem = Awaited<ReturnType<typeof listWatches>>['items'][number];

// 未読の数はどの画面でもサイドバーが引くので、組み立てを使い回す（db/cached-read.ts）。管理者とそれ以外の 2 つ
const unreadOf = (admin: boolean) =>
	cachedRead(['actorId'], (db, p) =>
		db
			.select({ n: count() })
			.from(watch)
			.innerJoin(issue, eq(issue.id, watch.issueId))
			.where(and(visibleWatch(db, admin, p.actorId), isUnread))
	);
const unreadAsAdmin = unreadOf(true);
const unreadAsOther = unreadOf(false);

/** 未読のウォッチの数（見えない課題は数えない）。全画面のサイドバーで引くので ctx.readBatch で読む */
export async function countUnreadWatches(ctx: AppContext): Promise<number> {
	const unread = ctx.actor.role === 'admin' ? unreadAsAdmin : unreadAsOther;
	const [[row]] = await ctx.readBatch([unread(ctx.db, { actorId: ctx.actor.id })]);
	return row?.n ?? 0;
}

/**
 * 自分で課題を書き込んだとき、自分のウォッチを既読に戻す文。課題を書き込む batch の最後に入れる
 * （同じ batch の文は順に実行されるので、トリガーが立てた未読を外せる）
 */
export function clearOwnWatchUnread(ctx: AppContext, issueIds: string[]) {
	return ctx.db
		.update(watch)
		.set({ unread: false })
		.where(and(eq(watch.userId, ctx.actor.id), inList(watch.issueId, issueIds), isUnread));
}
