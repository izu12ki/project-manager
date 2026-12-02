// 課題一覧の CSV 出力。Backlog の課題 CSV と同じ列・書き方で組み立てる（Backlog 用に作った Excel の表やマクロが使えるように）。
// ブラウザで使う（$lib/server を import しない）。日時はブラウザのローカル時刻で書く（取り込みの読み方と同じ）。
import { BACKLOG_EXPORT_COLUMNS } from './backlog-export-columns';
import {
	customValueCsv,
	visibleCustomValues,
	type CustomFieldDef,
	type CustomValues
} from './custom-fields';
import { PRIORITY_LABEL, RESOLUTION_LABEL, type Priority, type Resolution } from './labels';

export { BACKLOG_EXPORT_COLUMNS };

export interface ExportProject {
	id: string;
	key: string;
	name: string;
}

export interface ExportIssue {
	id: string;
	number: number;
	title: string;
	description: string;
	typeId: string | null;
	typeName: string | null;
	/** プロジェクトのカテゴリー順 */
	categories: { id: string; name: string }[];
	status: string;
	statusName: string;
	priority: Priority;
	resolution: Resolution | null;
	milestoneId: string | null;
	milestoneName: string | null;
	/** 設定した順 */
	assignees: { id: string; name: string }[];
	reporterId: string;
	reporterName: string;
	parentNumber: number | null;
	/** 'YYYY-MM-DD' */
	startDate: string | null;
	dueDate: string | null;
	/** 時間。未設定は null */
	estimatedHours: number | null;
	actualHours: number | null;
	createdAt: Date;
	updatedAt: Date;
	attachmentCount: number;
	commentCount: number;
	/** カスタム属性の値（出さない値も含む。CSV にするときに落とす） */
	customValues: CustomValues;
}

export interface ExportComment {
	issueId: string;
	authorName: string;
	body: string;
	createdAt: Date;
}

type Column = (typeof BACKLOG_EXPORT_COLUMNS)[number];

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** 'YYYY/MM/DD HH:MM'（ローカル時刻） */
function dateTime(d: Date): string {
	return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 'YYYY-MM-DD' → 'YYYY/MM/DD' */
const date = (ymd: string | null) => (ymd ? ymd.replaceAll('-', '/') : '');

/** Backlog と同じく、セル内の改行は 2 文字の「\n」で書く。すべてのセルを引用符で囲む */
function cell(value: string): string {
	return `"${value.replace(/\r\n|\r|\n/g, '\\n').replaceAll('"', '""')}"`;
}

/** 時間は `2.5`・`3` の形（末尾の 0 は付けない）。未設定は空 */
const hours = (n: number | null) => (n === null ? '' : String(n));

function issueCells(p: ExportProject, i: ExportIssue): Record<Column, string> {
	return {
		ID: i.id,
		プロジェクトID: p.id,
		プロジェクト名: p.name,
		キーID: String(i.number),
		キー: `${p.key}-${i.number}`,
		種別ID: i.typeId ?? '',
		種別: i.typeName ?? '',
		カテゴリーID: i.categories.map((c) => c.id).join(','),
		カテゴリー名: i.categories.map((c) => c.name).join(','),
		// このツールにない項目は空にする（発生バージョン・共有）。
		// 最後に更新した人は記録していない（編集履歴から引くと読み取りが増える）
		バージョンID: '',
		発生バージョン: '',
		件名: i.title,
		詳細: i.description,
		状態ID: i.status,
		状態: i.statusName,
		優先度ID: i.priority,
		優先度: PRIORITY_LABEL[i.priority],
		マイルストーンID: i.milestoneId ?? '',
		マイルストーン: i.milestoneName ?? '',
		完了理由ID: i.resolution ?? '',
		完了理由: i.resolution ? RESOLUTION_LABEL[i.resolution] : '',
		担当者ID: i.assignees.map((a) => a.id).join(','),
		担当者: i.assignees.map((a) => a.name).join(','),
		登録者ID: i.reporterId,
		登録者: i.reporterName,
		登録日: dateTime(i.createdAt),
		親課題キー: i.parentNumber === null ? '' : `${p.key}-${i.parentNumber}`,
		開始日: date(i.startDate),
		期限日: date(i.dueDate),
		予定時間: hours(i.estimatedHours),
		実績時間: hours(i.actualHours),
		更新者ID: '',
		更新者: '',
		更新日: dateTime(i.updatedAt),
		添付: String(i.attachmentCount),
		共有: ''
	};
}

/**
 * 課題（並べたい順）とコメント（課題の ID ごと、古い順）から CSV の文字列を作る。
 * コメント列の数は、コメントの最も多い課題に合わせる（Backlog と同じ）。行の区切りは LF
 */
export function backlogExportCsv(
	project: ExportProject,
	issues: ExportIssue[],
	comments: ReadonlyMap<string, ExportComment[]>,
	customFields: CustomFieldDef[] = []
): string {
	const commentColumns = Math.max(0, ...issues.map((i) => comments.get(i.id)?.length ?? 0));
	const header = [
		...BACKLOG_EXPORT_COLUMNS,
		...Array.from({ length: commentColumns }, (_, n) => `コメント${n + 1}`),
		// カスタム属性の列はコメント列の後ろ（設定の順）
		...customFields.map((f) => f.name)
	];
	const lines = [header.map(cell).join(',')];
	for (const i of issues) {
		const values = issueCells(project, i);
		const own = comments.get(i.id) ?? [];
		const shown = visibleCustomValues(customFields, i.typeId, i.customValues);
		const row = [
			...BACKLOG_EXPORT_COLUMNS.map((c) => values[c]),
			...Array.from({ length: commentColumns }, (_, n) => {
				const c = own[n];
				return c ? `${dateTime(c.createdAt)} ${c.authorName}\n${c.body}` : '';
			}),
			// その課題の種別に出さない属性・消した選択肢は空
			...customFields.map((f) => customValueCsv(f, shown[f.id]))
		];
		lines.push(row.map(cell).join(','));
	}
	return lines.join('\n') + '\n';
}

/** `{プロジェクトキー}-issues-YYYYMMDD.csv`（ローカルの日付） */
export function exportFileName(projectKey: string, now: Date): string {
	return `${projectKey}-issues-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.csv`;
}
