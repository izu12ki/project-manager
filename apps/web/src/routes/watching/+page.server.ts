import { redirect } from '@sveltejs/kit';
import { ISSUE_PAGE_SIZE, lastPage, parsePage, withPage } from '#lib/pagination.ts';
import { appContext } from '#lib/server/context.ts';
import { AppError, handleAction, handleLoad } from '#lib/server/errors.ts';
import {
	listWatches,
	unwatchIssue,
	updateWatchNote,
	type WatchFilters
} from '#lib/server/services/watches.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const q = url.searchParams;
	const filters: Required<WatchFilters> = { unread: q.get('filter') === 'unread' };
	const page = parsePage(q);
	const { items, total } = await handleLoad(() => listWatches(appContext(locals), filters, page));
	// ウォッチが減った後の古いリンクなどで最後のページを越えたら、最後のページへ
	const last = lastPage(total, ISSUE_PAGE_SIZE);
	if (page > last) redirect(303, `${url.pathname}${withPage(q, last)}`);
	return { items, total, page, filters };
};

/** フォームの課題（プロジェクトキーと番号） */
function targetOf(fd: FormData): { key: string; number: number } {
	const key = String(fd.get('key') ?? '');
	const number = Number(fd.get('number'));
	if (!key || !Number.isInteger(number) || number < 1) {
		throw new AppError('validation', '課題を指定してください');
	}
	return { key, number };
}

export const actions: Actions = {
	unwatch: async ({ locals, request }) =>
		handleAction(async () => {
			const { key, number } = targetOf(await request.formData());
			await unwatchIssue(appContext(locals), key, number);
		}),
	note: async ({ locals, request }) =>
		handleAction(async () => {
			const fd = await request.formData();
			const { key, number } = targetOf(fd);
			await updateWatchNote(appContext(locals), key, number, {
				note: String(fd.get('note') ?? '')
			});
		})
};
