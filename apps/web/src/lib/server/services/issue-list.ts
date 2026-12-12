// 課題一覧・起票の画面に要る行を 1 回の batch（D1 への 1 往復）で引く。方式は project-access.ts の先頭を参照
import { and, eq, ne, sql, type Placeholder, type SQL } from 'drizzle-orm';
import { DONE_STATUS } from '#lib/labels.ts';
import {
	isDefaultListFilters,
	normalizeStatuses,
	onlyKeys,
	type ListFilters
} from '#lib/issue-filters.ts';
import { DEFAULT_ISSUE_SORT, type IssueSort } from '#lib/issue-sort.ts';
import { ISSUE_PAGE_SIZE } from '#lib/pagination.ts';
import { authorize } from '../authz';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { cachedRead } from '../db/cached-read';
import { inList } from '../db/limits';
import { issue, projectIssueCount } from '../db/schema';
import { customFieldsQuery, toCustomFieldDef } from './custom-fields';
import { categoriesQuery, milestonesQuery } from './issue-fields';
import {
	deletedIssuesQuery,
	listFilterConds,
	issueListViewQuery,
	parentByNumberQuery,
	parentCandidatesQuery,
	readsByPerson,
	sortOrder
} from './issues';
import { issueNamer, issueTypesRead } from './issue-names';
import {
	cachedByKey,
	checkProjectAccess,
	ofProject,
	projectAccessRead,
	type ProjectCond
} from './project-access';
import { assignableUsersRead, toAssignable } from './assignable-cache';

// 組み立てを使い回す（db/cached-read.ts）
const categoriesOf = cachedByKey(categoriesQuery);
const milestonesOf = cachedByKey(milestonesQuery);
const customFieldsOf = cachedByKey(customFieldsQuery);
const deletedIssuesOf = cachedByKey(deletedIssuesQuery);
const parentCandidatesOf = cachedByKey((db, of) => parentCandidatesQuery(db, of));

type PageWindow = { limit: number | Placeholder; offset: number | Placeholder };

/** 1 ページ分の課題の ID だけを先に選ぶ条件（id IN (…)）。列は、この条件で絞った後に引く */
export function pageIdsCond(db: DB, where: SQL | undefined, order: SQL[], page: PageWindow) {
	const ids = db
		.select({ id: issue.id })
		.from(issue)
		.where(where)
		.orderBy(...order)
		.limit(page.limit)
		.offset(page.offset);
	return inList(issue.id, ids);
}

/**
 * 一覧の 1 ページ。番号の順は索引（プロジェクト・番号）の順に読み、1 ページ分で止まるので、そのまま引く。
 * ほかの並び順と、人の索引から読む絞り込み（readsByPerson）では、1 ページ分の ID を先に選んでから列を引く。
 * SQLite が条件に合う課題をすべて並べてから 1 ページを取るときは、並べる前にすべての課題で親課題の番号を引くため。
 * ID を先に選ぶと 1 ページで約 75 行多く読むので、条件に合う課題のうち親課題のあるものが少ないと、かえって増える
 */
function listPageQuery(
	db: DB,
	where: SQL | undefined,
	sort: IssueSort,
	page: PageWindow,
	filters: ListFilters
) {
	const order = sortOrder(sort);
	if (sort.key === 'number' && !readsByPerson(filters))
		return issueListViewQuery(db, where, order).limit(page.limit).offset(page.offset);
	return issueListViewQuery(db, pageIdsCond(db, where, order, page), order);
}

/** 条件に合う課題の数（課題一覧と API の一覧で使う） */
export function countQuery(db: DB, where: SQL | undefined) {
	return db
		.select({ total: sql<number>`count(*)`.as('issue_total') })
		.from(issue)
		.where(where);
}

/** ステータス以外で絞っていないか（キーワード・担当者なども含めて、ステータスのほかに条件がない） */
export const onlyStatusFilter = (filters: ListFilters) => onlyKeys(filters, ['statuses']);

/**
 * ステータスだけで絞った課題の数（statuses が undefined ならすべて、['open'] なら完了以外、ほかは選んだステータス）。
 * 課題を数えずに、トリガーが保つプロジェクト・ステータスごとの数（project_issue_count）を足す（読む行はステータスの数だけ）
 */
export function statusCountQuery(db: DB, of: ProjectCond, statuses: string[] | undefined) {
	const s = normalizeStatuses(statuses ?? []);
	return db
		.select({ total: sql<number>`coalesce(sum(${projectIssueCount.n}), 0)`.as('issue_total') })
		.from(projectIssueCount)
		.where(
			and(
				of(projectIssueCount.projectId),
				s === undefined
					? undefined
					: s[0] === 'open'
						? ne(projectIssueCount.status, DONE_STATUS)
						: s.length === 1
							? eq(projectIssueCount.status, s[0])
							: inList(projectIssueCount.status, s)
			)
		);
}

/** 一覧を開いたときの絞り込み（完了以外）。画面の既定と同じにする（#lib/issue-filters.ts の parseListFilters） */
const DEFAULT_LIST_FILTERS: ListFilters = { statuses: ['open'] };

// 既定の絞り込みの一覧（一覧を開いたとき）の 1 ページと件数は、並び順ごとに組み立てを使い回す。
// ほかの絞り込みでは値によって文の形が変わる（'none' など）ので、そのときは毎回組み立てる。
// listFilterConds のキーはキーワード検索にだけ使うので、既定の絞り込みでは使われない
const defaultCount = cachedRead(['key'], (db, p) =>
	statusCountQuery(db, ofProject(db, p.key), DEFAULT_LIST_FILTERS.statuses)
);
const defaultPages = new Map<string, ReturnType<typeof defaultPageRead>>();
function defaultPageRead(sort: IssueSort) {
	return cachedRead(['key', 'limit', 'offset'], (db, p) =>
		listPageQuery(
			db,
			listFilterConds('', ofProject(db, p.key), DEFAULT_LIST_FILTERS),
			sort,
			p,
			DEFAULT_LIST_FILTERS
		)
	);
}
function defaultPage(sort: IssueSort) {
	const id = `${sort.key} ${sort.order}`;
	let read = defaultPages.get(id);
	if (!read) defaultPages.set(id, (read = defaultPageRead(sort)));
	return read;
}
// 既定の並び順（一覧を開いたとき）の分は、起動時に組み立てられるよう先に作っておく（buildCachedReads）
defaultPage(DEFAULT_ISSUE_SORT);

/**
 * 課題一覧の 1 ページ分（ISSUE_PAGE_SIZE 件）と、条件に合う課題の総数。
 * 全件を読むと、Backlog から移した数千件のプロジェクトで 1 回の表示の CPU 時間が 100ms を超えるため
 */
export async function getIssueListRows(
	ctx: AppContext,
	key: string,
	filters: ListFilters,
	sort: IssueSort,
	page = 1
) {
	const { db } = ctx;
	const offset = (page - 1) * ISSUE_PAGE_SIZE;
	const filtered = !isDefaultListFilters(filters);
	const where = filtered ? listFilterConds(key, ofProject(db, key), filters) : undefined;
	const [access, issues, [{ total }], assignees, categories, milestones, deletedIssues, types] =
		await ctx.readBatch([
			projectAccessRead(ctx, key),
			filtered
				? listPageQuery(db, where, sort, { limit: ISSUE_PAGE_SIZE, offset }, filters)
				: defaultPage(sort)(db, { key, limit: ISSUE_PAGE_SIZE, offset }),
			!filtered
				? defaultCount(db, { key })
				: onlyStatusFilter(filters)
					? statusCountQuery(db, ofProject(db, key), filters.statuses)
					: countQuery(db, where),
			assignableUsersRead(db, key),
			categoriesOf(db, key),
			milestonesOf(db, key),
			deletedIssuesOf(db, key),
			issueTypesRead(db, key)
		]);
	const project = checkProjectAccess(ctx, access);
	const assignable = toAssignable(assignees);
	// 名前は同じ batch で読んだプロジェクトの一覧から付ける（課題ごとに名前の表を引かない。issues.ts の issueListViewQuery）
	const names = await issueNamer(db, issues, { types, categories, milestones, users: assignable });
	return {
		project,
		issues: issues.map(({ typeId, milestoneId, assigneeIds, categoryIds, ...i }) => ({
			...i,
			...names({ typeId, milestoneId, assigneeIds, categoryIds })
		})),
		total,
		assignees: assignable,
		categories,
		milestones,
		deletedIssues
	};
}

/**
 * 起票の画面。起票できない人（閲覧者）は forbidden。
 * parentNumber（「子課題を追加」から来たときの親）は、候補（新しいものから一定数）に入らない古い課題でも引く
 */
export async function getNewIssueRows(ctx: AppContext, key: string, parentNumber?: number) {
	const { db } = ctx;
	const of = ofProject(db, key);
	const [access, assignable, categories, milestones, parentCandidates, parents, customFields] =
		await ctx.readBatch([
			projectAccessRead(ctx, key),
			assignableUsersRead(db, key),
			categoriesOf(db, key),
			milestonesOf(db, key),
			parentCandidatesOf(db, key),
			// 番号は 1 から振るので、0 はどの課題にも当たらない
			parentByNumberQuery(db, of, parentNumber ?? 0),
			customFieldsOf(db, key)
		]);
	const project = checkProjectAccess(ctx, access);
	authorize(ctx.actor, 'issue:create');
	return {
		project,
		assignable: toAssignable(assignable),
		categories,
		milestones,
		parentCandidates,
		parent: parents[0] ?? null,
		customFields: customFields.map(toCustomFieldDef)
	};
}
