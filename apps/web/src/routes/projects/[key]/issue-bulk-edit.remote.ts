import * as v from 'valibot';
import { command } from '$app/server';
import { remoteContext, runCommand } from '#lib/server/remote-helpers.ts';
import { bulkEditIssues } from '#lib/server/services/issue-bulk.ts';
import { listBulkEditNumbers } from '#lib/server/services/issue-export.ts';

// 課題一覧のまとめて操作（IssueBulkEdit.svelte と一覧の画面がボタンから呼ぶ）。どちらも command にするのは、
// 一回きりの呼び出しで画面のキャッシュが要らず、番号の配列を URL に載せないため（CSV 出力と同じ）。
// 入力の細かい検証はサービスで行う

/** 「条件に一致するすべて」の課題番号。search は課題一覧の URL のクエリ（'?status=all&…'） */
export const bulkEditNumbers = command(
	v.object({ key: v.string(), search: v.pipe(v.string(), v.maxLength(4000)) }),
	({ key, search }) => runCommand(() => listBulkEditNumbers(remoteContext(), key, search))
);

/** 番号の課題（BULK_EDIT_CHUNK 件まで）に同じ変更とコメントを当てる */
export const bulkEdit = command(
	v.object({
		key: v.string(),
		opId: v.string(),
		numbers: v.array(v.number()),
		changes: v.record(v.string(), v.unknown()),
		comment: v.optional(v.string())
	}),
	({ key, ...input }) => runCommand(() => bulkEditIssues(remoteContext(), key, input))
);
