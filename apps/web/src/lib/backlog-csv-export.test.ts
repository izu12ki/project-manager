import { describe, expect, it } from 'vitest';
import {
	BACKLOG_EXPORT_COLUMNS,
	backlogExportCsv,
	exportFileName,
	type ExportComment,
	type ExportIssue,
	type ExportProject
} from '#lib/backlog-csv-export.ts';
import type { CustomFieldDef } from '#lib/custom-fields.ts';
import { readBacklogIssues, toEpoch } from '#lib/backlog-issues.ts';
import { parseCsv } from '#lib/csv.ts';

const P: ExportProject = { id: 'proj-1', key: 'ACME', name: '顧客サイト' };

function issue(over: Partial<ExportIssue> = {}): ExportIssue {
	return {
		id: 'issue-12',
		number: 12,
		title: 'ログイン画面を直す',
		description: '本文',
		typeId: 'type-1',
		typeName: 'バグ',
		categories: [
			{ id: 'c1', name: '機能A' },
			{ id: 'c2', name: '機能B' }
		],
		status: 'in_progress',
		statusName: '処理中',
		priority: 'high',
		resolution: 'fixed',
		milestoneId: 'm1',
		milestoneName: 'v1.0',
		assignees: [
			{ id: 'u1', name: '山田 太郎' },
			{ id: 'u2', name: '佐藤 花子' }
		],
		reporterId: 'u3',
		reporterName: '鈴木 一郎',
		parentNumber: 3,
		startDate: '2026-12-01',
		dueDate: '2026-12-24',
		estimatedHours: 3,
		actualHours: 2.5,
		createdAt: new Date(2026, 10, 29, 9, 5),
		updatedAt: new Date(2026, 10, 30, 18, 0),
		attachmentCount: 2,
		commentCount: 0,
		customValues: {},
		...over
	};
}

const comment = (
	issueId: string,
	body: string,
	at: Date,
	authorName = '山田 太郎'
): ExportComment => ({
	issueId,
	authorName,
	body,
	createdAt: at
});

/** 見出しの名前 → その行の値 */
function rowByName(csv: string, index = 1): Record<string, string> {
	const [header, ...rows] = parseCsv(csv);
	return Object.fromEntries(header.map((h, i) => [h, rows[index - 1][i]]));
}

describe('backlogExportCsv', () => {
	it('見出しは Backlog の 36 列とコメント列', () => {
		const c1 = comment('a', '1 件目', new Date(2026, 10, 1, 10, 0));
		const c2 = comment('b', '2 件目', new Date(2026, 10, 2, 10, 0));
		const csv = backlogExportCsv(
			P,
			[issue({ id: 'a' }), issue({ id: 'b' })],
			new Map([
				['a', [c1]],
				['b', [c1, c2]]
			])
		);
		expect(BACKLOG_EXPORT_COLUMNS).toHaveLength(36);
		expect(parseCsv(csv)[0]).toEqual([...BACKLOG_EXPORT_COLUMNS, 'コメント1', 'コメント2']);
		// コメントの少ない行も見出しと同じ数のセル
		expect(parseCsv(csv)[1]).toHaveLength(38);
	});

	it('コメントがなければコメント列を出さない', () => {
		const rows = parseCsv(backlogExportCsv(P, [issue()], new Map()));
		expect(rows[0]).toEqual([...BACKLOG_EXPORT_COLUMNS]);
		expect(rows[1]).toHaveLength(36);
	});

	describe('カスタム属性', () => {
		const sev: CustomFieldDef = {
			id: 'f1',
			name: '重要度',
			type: 'select',
			description: '',
			required: false,
			issueTypeIds: [],
			items: [
				{ id: 'i1', name: '高' },
				{ id: 'i2', name: '低' }
			]
		};
		const check: CustomFieldDef = {
			id: 'f2',
			name: '確認項目',
			type: 'multiSelect',
			description: '',
			required: false,
			issueTypeIds: [],
			items: [
				{ id: 'j1', name: '表示' },
				{ id: 'j2', name: '印刷' },
				{ id: 'j3', name: '保存' }
			]
		};
		const bugOnly: CustomFieldDef = {
			id: 'f3',
			name: '再現手順',
			type: 'text',
			description: '',
			required: false,
			issueTypeIds: ['type-9'],
			items: []
		};

		it('属性の列はコメント列の後ろに、設定の順で', () => {
			const c1 = comment('a', '1 件目', new Date(2026, 10, 1, 10, 0));
			const csv = backlogExportCsv(
				P,
				[
					issue({
						id: 'a',
						customValues: { f1: 'i1', f2: ['j2', 'j1'], f3: 'x', gone: 'y' }
					})
				],
				new Map([['a', [c1]]]),
				[sev, check, bugOnly]
			);
			const rows = parseCsv(csv);
			expect(rows[0].slice(-4)).toEqual(['コメント1', '重要度', '確認項目', '再現手順']);
			const r = rowByName(csv);
			expect(r['重要度']).toBe('高');
			expect(r['確認項目']).toBe('表示,印刷');
			// この課題の種別（type-1）に出さない属性は空
			expect(r['再現手順']).toBe('');
		});

		it('属性がなければ今までと同じ列', () => {
			const csv = backlogExportCsv(P, [issue({ customValues: { f1: 'i1' } })], new Map());
			expect(parseCsv(csv)[0]).toEqual([...BACKLOG_EXPORT_COLUMNS]);
			expect(csv).toBe(backlogExportCsv(P, [issue()], new Map(), []));
		});
	});

	it('1 行の値', () => {
		expect(rowByName(backlogExportCsv(P, [issue()], new Map()))).toEqual({
			ID: 'issue-12',
			プロジェクトID: 'proj-1',
			プロジェクト名: '顧客サイト',
			キーID: '12',
			キー: 'ACME-12',
			種別ID: 'type-1',
			種別: 'バグ',
			カテゴリーID: 'c1,c2',
			カテゴリー名: '機能A,機能B',
			バージョンID: '',
			発生バージョン: '',
			件名: 'ログイン画面を直す',
			詳細: '本文',
			状態ID: 'in_progress',
			状態: '処理中',
			優先度ID: 'high',
			優先度: '高',
			マイルストーンID: 'm1',
			マイルストーン: 'v1.0',
			完了理由ID: 'fixed',
			完了理由: '対応済み',
			担当者ID: 'u1,u2',
			担当者: '山田 太郎,佐藤 花子',
			登録者ID: 'u3',
			登録者: '鈴木 一郎',
			登録日: '2026/11/29 09:05',
			親課題キー: 'ACME-3',
			開始日: '2026/12/01',
			期限日: '2026/12/24',
			予定時間: '3',
			実績時間: '2.5',
			更新者ID: '',
			更新者: '',
			更新日: '2026/11/30 18:00',
			添付: '2',
			共有: ''
		});
	});

	it('空の項目', () => {
		const row = rowByName(
			backlogExportCsv(
				P,
				[
					issue({
						typeId: null,
						typeName: null,
						categories: [],
						priority: 'none',
						resolution: null,
						milestoneId: null,
						milestoneName: null,
						assignees: [],
						parentNumber: null,
						startDate: null,
						dueDate: null,
						estimatedHours: null,
						actualHours: null,
						attachmentCount: 0
					})
				],
				new Map()
			)
		);
		expect(row).toMatchObject({
			種別ID: '',
			種別: '',
			カテゴリーID: '',
			カテゴリー名: '',
			優先度ID: 'none',
			優先度: 'なし',
			完了理由ID: '',
			完了理由: '',
			マイルストーンID: '',
			マイルストーン: '',
			担当者ID: '',
			担当者: '',
			親課題キー: '',
			開始日: '',
			期限日: '',
			予定時間: '',
			実績時間: '',
			添付: '0'
		});
	});

	it('本文の改行・引用符・カンマを 1 つのセルに書く', () => {
		const csv = backlogExportCsv(
			P,
			[issue({ description: '1行目\r\n- 箇条書き, "引用"\r=SUM(A1)\n' })],
			new Map()
		);
		expect(csv).toContain('"1行目\\n- 箇条書き, ""引用""\\n=SUM(A1)\\n"');
		// 見出し・1 行・最後の LF の後の空
		expect(csv.split('\n')).toHaveLength(3);
		expect(csv.endsWith('\n')).toBe(true);
	});

	it('すべてのセルを引用符で囲む', () => {
		const [header] = backlogExportCsv(P, [issue()], new Map()).split('\n');
		expect(header.startsWith('"ID","プロジェクトID","プロジェクト名",')).toBe(true);
	});

	it('コメントのセルは日時・名前・本文で、渡した順（古い順）', () => {
		const csv = backlogExportCsv(
			P,
			[issue({ id: 'a' })],
			new Map([
				[
					'a',
					[
						comment('a', '先のコメント\n2 行目', new Date(2026, 10, 29, 9, 5)),
						comment('a', '後のコメント', new Date(2026, 11, 1, 14, 30), '佐藤 花子')
					]
				]
			])
		);
		expect(csv).toContain('"2026/11/29 09:05 山田 太郎\\n先のコメント\\n2 行目"');
		const row = rowByName(csv);
		expect(row['コメント2']).toBe('2026/12/01 14:30 佐藤 花子\\n後のコメント');
	});

	it('取り込みで読み直せる', () => {
		const parent = issue({
			id: 'p',
			number: 3,
			title: '親',
			parentNumber: null,
			assignees: [{ id: 'u1', name: '山田 太郎' }]
		});
		const child = issue({
			id: 'c',
			description: '1 行目\n\n- 箇条書き, "引用"',
			assignees: [{ id: 'u1', name: '山田 太郎' }],
			commentCount: 2
		});
		const r = readBacklogIssues(
			backlogExportCsv(
				P,
				[parent, child],
				new Map([
					[
						'c',
						[
							comment('c', '確認しました', new Date(2026, 10, 29, 9, 5)),
							comment(
								'c',
								'直しました\n確認をお願いします',
								new Date(2026, 10, 30, 10, 0),
								'佐藤 花子'
							)
						]
					]
				])
			)
		);
		if (!r.ok) throw new Error(r.message);
		expect(r.rows).toHaveLength(2);
		const row = r.rows[1];
		expect(row).toMatchObject({
			key: 'ACME-12',
			keyId: 12,
			type: 'バグ',
			categories: ['機能A', '機能B'],
			milestones: ['v1.0'],
			title: 'ログイン画面を直す',
			description: '1 行目\n\n- 箇条書き, "引用"',
			status: '処理中',
			priority: '高',
			resolution: '対応済み',
			assignee: '山田 太郎',
			reporter: '鈴木 一郎',
			parentKey: 'ACME-3',
			createdAt: toEpoch('2026/11/29 09:05'),
			updatedAt: toEpoch('2026/11/30 18:00'),
			startDate: '2026-12-01',
			dueDate: '2026-12-24',
			estimatedHours: '3',
			actualHours: '2.5',
			attachments: 2,
			extra: []
		});
		expect(row.comments).toEqual([
			{ at: toEpoch('2026/11/29 09:05'), author: '山田 太郎', body: '確認しました' },
			{
				at: toEpoch('2026/11/30 10:00'),
				author: '佐藤 花子',
				body: '直しました\n確認をお願いします'
			}
		]);
		expect(r.rows[0].parentKey).toBe('');
	});
});

describe('exportFileName', () => {
	it('プロジェクトキーとローカルの日付', () => {
		expect(exportFileName('ACME', new Date(2026, 0, 5, 23, 59))).toBe('ACME-issues-20260105.csv');
	});
});
