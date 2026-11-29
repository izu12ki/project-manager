import * as v from 'valibot';
import { command } from '$app/server';
import { EXPORT_ISSUE_CHUNK } from '#lib/issue-export.ts';
import { remoteContext, runCommand } from '#lib/server/remote-helpers.ts';
import {
	getExportComments,
	getExportIssues,
	listExportIssueIds
} from '#lib/server/services/issue-export.ts';

// 課題一覧の CSV 出力（IssueExport.svelte がボタンから順に呼ぶ）。読み取りだけだが command にするのは、
// 一回きりの呼び出しで画面のキャッシュが要らず、ID 100 個を URL に載せないため（previewIssueImport と同じ）
const Ids = v.pipe(v.array(v.pipe(v.string(), v.maxLength(64))), v.maxLength(EXPORT_ISSUE_CHUNK));

/** search は課題一覧の URL のクエリ（'?status=all&…'） */
export const exportIssueIds = command(
	v.object({ key: v.string(), search: v.pipe(v.string(), v.maxLength(4000)) }),
	({ key, search }) => runCommand(() => listExportIssueIds(remoteContext(), key, search))
);

export const exportIssues = command(v.object({ key: v.string(), ids: Ids }), ({ key, ids }) =>
	runCommand(() => getExportIssues(remoteContext(), key, ids))
);

export const exportComments = command(
	v.object({
		key: v.string(),
		ids: Ids,
		offset: v.pipe(v.number(), v.integer(), v.minValue(0))
	}),
	({ key, ids, offset }) => runCommand(() => getExportComments(remoteContext(), key, ids, offset))
);
