import * as v from 'valibot';
import { command } from '$app/server';
import { EXPORT_ISSUE_CHUNK } from '#lib/issue-export.ts';
import { remoteContext, runCommand } from '#lib/server/remote-helpers.ts';
import {
	getExportComments,
	getExportCustomFields,
	getExportIssues,
	listExportIssueIds
} from '#lib/server/services/issue-export.ts';

// 課題一覧の CSV 出力（IssueExport.svelte がボタンから順に呼ぶ）。読み取りだけだが command にするのは、
// 一回きりの呼び出しで画面のキャッシュが要らず、ID の配列を URL に載せないため（previewIssueImport と同じ）
const Ids = v.pipe(v.array(v.pipe(v.string(), v.maxLength(64))), v.maxLength(EXPORT_ISSUE_CHUNK));

const Offset = v.pipe(v.number(), v.integer(), v.minValue(0));

/** search は課題一覧の URL のクエリ（'?status=all&…'） */
export const exportIssueIds = command(
	v.object({ key: v.string(), search: v.pipe(v.string(), v.maxLength(4000)), offset: Offset }),
	({ key, search, offset }) =>
		runCommand(() => listExportIssueIds(remoteContext(), key, search, { offset }))
);

export const exportIssues = command(v.object({ key: v.string(), ids: Ids }), ({ key, ids }) =>
	runCommand(() => getExportIssues(remoteContext(), key, ids))
);

export const exportComments = command(
	v.object({
		key: v.string(),
		ids: Ids,
		offset: Offset
	}),
	({ key, ids, offset }) => runCommand(() => getExportComments(remoteContext(), key, ids, offset))
);

/** CSV に付けるカスタム属性の定義。出力の最初に 1 回だけ呼ぶ */
export const exportCustomFields = command(v.object({ key: v.string() }), ({ key }) =>
	runCommand(() => getExportCustomFields(remoteContext(), key))
);
