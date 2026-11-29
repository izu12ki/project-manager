import { redirect } from '@sveltejs/kit';
import { parseListFilters } from '#lib/issue-filters.ts';
import { parseIssueSort } from '#lib/issue-sort.ts';
import { todayJst } from '#lib/labels.ts';
import { ISSUE_PAGE_SIZE, lastPage, parsePage, withPage } from '#lib/pagination.ts';
import { appContext } from '#lib/server/context.ts';
import { handleLoad } from '#lib/server/errors.ts';
import { getIssueListRows } from '#lib/server/services/issue-list.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const ctx = appContext(locals);
	const q = url.searchParams;
	// 既定は完了以外（status=all ですべて）。dates=none はタイムラインの「未設定の課題を一覧で見る」から来る
	const filters = parseListFilters(q, todayJst(), 'page');
	const sort = parseIssueSort(q);
	const page = parsePage(q);
	const rows = await handleLoad(() => getIssueListRows(ctx, params.key, filters, sort, page));
	// 課題が減った後の古いリンクなどで最後のページを越えたら、最後のページへ
	const last = lastPage(rows.total, ISSUE_PAGE_SIZE);
	if (page > last) redirect(303, `${url.pathname}${withPage(q, last)}`);
	const { issues, total, assignees, categories, milestones, deletedIssues } = rows;
	return { issues, total, page, assignees, categories, milestones, deletedIssues, filters, sort };
};
