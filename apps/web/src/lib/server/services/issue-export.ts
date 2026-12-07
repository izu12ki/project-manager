// 課題一覧の CSV 出力の読み取り。ブラウザ（#lib/issue-export.ts）が ID の一覧 → 課題 → コメントの順に少しずつ呼び、
// CSV はブラウザで組み立てる。1 回の応答を小さくして、件数が多くても 1 回の CPU 時間が Workers の無料プランの 10ms を超えないようにする。
// 課題の本体は OFFSET で送らず ID で引く（OFFSET は飛ばした行も D1 の読んだ行に数える）。OFFSET で送るのは ID の一覧だけで、
// 1 ページが大きいので読み直しは少ない（課題 3,000 件で約 6,000 行）
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { CustomFieldDef } from '#lib/custom-fields.ts';
import type { ExportComment, ExportIssue } from '#lib/backlog-csv-export.ts';
import { BULK_EDIT_MAX, BULK_EDIT_OVER_LIMIT } from '#lib/issue-bulk-edit.ts';
import {
	EXPORT_COMMENT_PAGE,
	EXPORT_ID_PAGE,
	EXPORT_ISSUE_CHUNK,
	EXPORT_MAX_ISSUES,
	overLimitMessage
} from '#lib/issue-export.ts';
import { parseListFilters } from '#lib/issue-filters.ts';
import { parseIssueSort } from '#lib/issue-sort.ts';
import { todayJst } from '#lib/labels.ts';
import { authorize, authorizeHeavy, authorizeHeavyRole } from '../authz';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { inList } from '../db/limits';
import { attachment, comment, issue, issueStatus, user } from '../db/schema';
import { AppError } from '../errors';
import { customFieldsQuery, toCustomFieldDef } from './custom-fields';
import { heavyOpsPolicyRead, toHeavyOpsPolicy } from './instance-settings';
import { listFilterConds, selectIssueList, sortOrder, toIssueListItems } from './issues';
import { checkProjectAccess, ofProject, projectAccessRead } from './project-access';

function checkIds(ids: string[]) {
	if (ids.length > EXPORT_ISSUE_CHUNK)
		throw new AppError('validation', `ID は ${EXPORT_ISSUE_CHUNK} 個まで指定できます`);
}

/**
 * 課題一覧の URL のクエリ（search）と同じ絞り込み・並び順の、課題の ID の一覧の offset から pageSize 件。
 * more は続きがあるか。max 件を超えるときは validation（ページの途中で届いたときも）
 */
export async function listExportIssueIds(
	ctx: AppContext,
	key: string,
	search: string,
	{
		offset = 0,
		max = EXPORT_MAX_ISSUES,
		pageSize = EXPORT_ID_PAGE
	}: { offset?: number; max?: number; pageSize?: number } = {}
): Promise<{ ids: string[]; more: boolean }> {
	authorizeHeavyRole(ctx.actor, 'export');
	const { db } = ctx;
	const { where, order } = matchingList(ctx, key, search);
	const limit = Math.max(0, Math.min(pageSize, max - offset));
	// 続きがあるかを見るために 1 件多く読む
	const [policy, access, rows] = await ctx.readBatch([
		heavyOpsPolicyRead(db),
		projectAccessRead(ctx, key),
		db
			.select({ id: issue.id })
			.from(issue)
			.where(where)
			.orderBy(...order)
			.limit(limit + 1)
			.offset(offset)
	]);
	authorizeHeavy(ctx.actor, 'export', toHeavyOpsPolicy(policy));
	checkProjectAccess(ctx, access);
	const more = rows.length > limit;
	if (more && offset + limit >= max) throw new AppError('validation', overLimitMessage(max));
	return { ids: rows.slice(0, limit).map((r) => r.id), more };
}

/** 課題一覧の URL のクエリ（search）と同じ絞り込み・並び順 */
function matchingList(ctx: AppContext, key: string, search: string) {
	const q = new URLSearchParams(search);
	return {
		where: listFilterConds(key, ofProject(ctx.db, key), parseListFilters(q, todayJst(), 'page')),
		order: sortOrder(parseIssueSort(q))
	};
}

/**
 * 課題一覧のまとめて操作の「条件に一致するすべて」。課題一覧と同じ絞り込み・並び順の課題番号を BULK_EDIT_MAX 件まで。
 * 超えたら validation（絞り込んでもらう）
 */
export async function listBulkEditNumbers(
	ctx: AppContext,
	key: string,
	search: string
): Promise<{ numbers: number[] }> {
	authorize(ctx.actor, 'issue:edit');
	const { where, order } = matchingList(ctx, key, search);
	const [policy, access, rows] = await ctx.readBatch([
		heavyOpsPolicyRead(ctx.db),
		projectAccessRead(ctx, key),
		ctx.db
			.select({ number: issue.number })
			.from(issue)
			.where(where)
			.orderBy(...order)
			.limit(BULK_EDIT_MAX + 1)
	]);
	authorizeHeavy(ctx.actor, 'bulkEdit', toHeavyOpsPolicy(policy));
	checkProjectAccess(ctx, access);
	if (rows.length > BULK_EDIT_MAX) throw new AppError('validation', BULK_EDIT_OVER_LIMIT);
	return { numbers: rows.map((r) => r.number) };
}

// 一覧の列に、CSV に要る列を足す（join した表の列と式には別名を付ける。issues.ts の listColumns と同じ理由）
const exportColumns = {
	description: issue.description,
	statusName: sql<string | null>`(select ${issueStatus.name} from ${issueStatus}
		where ${issueStatus.projectId} = ${issue.projectId} and ${issueStatus.key} = ${issue.status})`.as(
		'status_name'
	),
	reporterName: sql<string | null>`(select ${user.name} from ${user}
		where ${user.id} = ${issue.reporterId})`.as('reporter_name'),
	attachmentCount: sql<number>`(select count(*) from ${attachment}
		where ${attachment.issueId} = ${issue.id})`.as('attachment_count'),
	commentCount: sql<number>`(select count(*) from ${comment}
		where ${comment.issueId} = ${issue.id})`.as('comment_count')
};

/**
 * ID で引く文のプロジェクトの条件。`+project_id` にして、プロジェクトの索引を使わせない。
 * 索引が使えると、SQLite はプロジェクトの全課題を読んでから ID で絞り、1 回ごとに課題の数だけ D1 の読み取りが増える
 * （EXPLAIN QUERY PLAN で確かめた。テストが実行計画を確かめる）
 */
const ofProjectById = (db: DB, key: string) => ofProject(db, key)(sql`+${issue.projectId}`);

/** getExportIssues の文 */
export function exportIssuesQuery(db: DB, key: string, ids: string[]) {
	return selectIssueList(db, exportColumns).where(
		and(ofProjectById(db, key), isNull(issue.deletedAt), inList(issue.id, ids))
	);
}

/** getExportComments の文 */
export function exportCommentsQuery(db: DB, key: string, ids: string[], offset: number) {
	return db
		.select({
			issueId: comment.issueId,
			authorName: sql<string>`${user.name}`.as('author_name'),
			body: comment.body,
			createdAt: comment.createdAt
		})
		.from(comment)
		.innerJoin(issue, eq(issue.id, comment.issueId))
		.innerJoin(user, eq(user.id, comment.authorId))
		.where(and(inList(comment.issueId, ids), ofProjectById(db, key), isNull(issue.deletedAt)))
		.orderBy(asc(comment.issueId), asc(comment.createdAt), asc(comment.id))
		.limit(EXPORT_COMMENT_PAGE)
		.offset(offset);
}

/** ID（EXPORT_ISSUE_CHUNK 個まで）の課題。プロジェクトの削除していない課題だけ。順番は問わない */
export async function getExportIssues(
	ctx: AppContext,
	key: string,
	ids: string[]
): Promise<ExportIssue[]> {
	authorizeHeavyRole(ctx.actor, 'export');
	checkIds(ids);
	const { db } = ctx;
	const [policy, access, rows] = await ctx.readBatch([
		heavyOpsPolicyRead(db),
		projectAccessRead(ctx, key),
		exportIssuesQuery(db, key, ids)
	]);
	authorizeHeavy(ctx.actor, 'export', toHeavyOpsPolicy(policy));
	checkProjectAccess(ctx, access);
	return toIssueListItems(rows).map((r) => ({
		id: r.id,
		number: r.number,
		title: r.title,
		description: r.description,
		typeId: r.typeId,
		typeName: r.typeName,
		categories: r.categories,
		status: r.status,
		statusName: r.statusName ?? r.status,
		priority: r.priority,
		resolution: r.resolution,
		milestoneId: r.milestoneId,
		milestoneName: r.milestoneName,
		assignees: r.assignees,
		reporterId: r.reporterId,
		reporterName: r.reporterName ?? '',
		parentNumber: r.parentNumber,
		startDate: r.startDate,
		dueDate: r.dueDate,
		estimatedHours: r.estimatedHours,
		actualHours: r.actualHours,
		customValues: r.customValues,
		createdAt: r.createdAt,
		updatedAt: r.updatedAt,
		attachmentCount: r.attachmentCount,
		commentCount: r.commentCount
	}));
}

/** CSV の属性の列にする定義（設定の順）。ブラウザが出力の最初に 1 回だけ取る */
export async function getExportCustomFields(
	ctx: AppContext,
	key: string
): Promise<CustomFieldDef[]> {
	authorizeHeavyRole(ctx.actor, 'export');
	const { db } = ctx;
	const [policy, access, rows] = await ctx.readBatch([
		heavyOpsPolicyRead(db),
		projectAccessRead(ctx, key),
		customFieldsQuery(db, ofProject(db, key))
	]);
	authorizeHeavy(ctx.actor, 'export', toHeavyOpsPolicy(policy));
	checkProjectAccess(ctx, access);
	return rows.map(toCustomFieldDef);
}

/** ID（EXPORT_ISSUE_CHUNK 個まで）の課題のコメントを、課題ごとに古い順で、offset から EXPORT_COMMENT_PAGE 件まで */
export async function getExportComments(
	ctx: AppContext,
	key: string,
	ids: string[],
	offset: number
): Promise<ExportComment[]> {
	authorizeHeavyRole(ctx.actor, 'export');
	checkIds(ids);
	const { db } = ctx;
	const [policy, access, rows] = await ctx.readBatch([
		heavyOpsPolicyRead(db),
		projectAccessRead(ctx, key),
		exportCommentsQuery(db, key, ids, offset)
	]);
	authorizeHeavy(ctx.actor, 'export', toHeavyOpsPolicy(policy));
	checkProjectAccess(ctx, access);
	return rows;
}
