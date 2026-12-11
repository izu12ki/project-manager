import { asc, eq } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { readBacklogIssues, type BacklogIssueRow } from '#lib/backlog-issues.ts';
import { decodeCsv } from '#lib/csv.ts';
import { PROJECT_STATUS_MAX } from '#lib/board-limits.ts';
import type { Actor } from '../authz';
import type { DB } from '../db';
import {
	category,
	comment,
	invitation,
	issue,
	issueChange,
	issueStatus,
	issueType,
	milestone,
	notification,
	project,
	projectMember,
	user
} from '../db/schema';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import { importIssues, planIssueImport, type IssueImportPlan } from './issue-import';
import { listCategories } from './issue-fields';
import { createCustomField, listCustomFields } from './custom-fields';
import { listIssueTypes } from './issue-fields';
import { createIssue } from './issues';
import { unknownUserInsert } from './users';

function fixture(name: string): BacklogIssueRow[] {
	const text = decodeCsv(readFileSync(new URL(`../../testdata/backlog/${name}`, import.meta.url)));
	const result = readBacklogIssues(text);
	if (!result.ok) throw new Error(result.message);
	return result.rows;
}

let n = 0;
function row(over: Partial<BacklogIssueRow> = {}): BacklogIssueRow {
	n += 1;
	return {
		rowNumber: n + 1,
		key: `DEMO-${n}`,
		keyId: n,
		type: '',
		categories: [],
		milestones: [],
		version: '',
		title: `課題 ${n}`,
		description: '',
		status: '未対応',
		priority: '中',
		resolution: '',
		assignee: '',
		reporter: '',
		parentKey: '',
		createdAt: new Date(2024, 0, 1, 9, 0).getTime(),
		updatedAt: null,
		startDate: '',
		dueDate: '',
		estimatedHours: '',
		actualHours: '',
		attachments: 0,
		extra: [],
		comments: [],
		...over
	};
}

describe('issue-import: plan', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor;
	let member: Actor;
	let projectId: string;

	beforeEach(async () => {
		n = 0;
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin', '管理者');
		member = await seedUser(db, 'member', '鈴木 花子');
		({ id: projectId } = await seedProject(db, { key: 'DEMO', members: [member] }));
	});

	const plan = (rows: BacklogIssueRow[], key = 'DEMO') =>
		planIssueImport(ctxOf(base, admin), key, { rows });

	it('管理者以外は使えず、アーカイブ済みのプロジェクトには取り込めない', async () => {
		await expect(
			planIssueImport(ctxOf(base, member), 'DEMO', { rows: [row()] })
		).rejects.toMatchObject({ code: 'forbidden' });
		await seedProject(db, { key: 'OLD', archived: true });
		await expect(plan([row()], 'OLD')).rejects.toMatchObject({ code: 'conflict' });
	});

	it('固定の CSV から件数・作るもの・行のエラーを返す', async () => {
		const p = await plan(fixture('issues.csv'));
		expect(p).toMatchObject({
			issues: 6,
			comments: 5,
			firstNumber: 1,
			backlogProjects: ['DEMO'],
			created: {
				statuses: ['保留'],
				types: ['調査'],
				categories: ['機能A', '確定度 60%', '機能B'],
				milestones: ['v1.0']
			},
			rowErrors: [{ rowNumber: 8, key: 'DEMO-7', reason: '件名がありません' }],
			alreadyImported: [],
			extraColumns: [],
			customFieldColumns: []
		});
	});

	it('値のある知らない列の名前を、取り込む行で最初に出た順に返す', async () => {
		const p = await plan([
			row({ extra: [{ name: '顧客', value: '架空商事' }] }),
			row({
				extra: [
					{ name: '顧客', value: '架空工業' },
					{ name: '見積額', value: '1,000' }
				]
			}),
			row({ title: '', extra: [{ name: '取り込まない行の列', value: 'x' }] })
		]);
		expect(p.extraColumns).toEqual(['顧客', '見積額']);
	});

	it('名前は空白を無視して自動で選び、同名が複数なら選ばない', async () => {
		const dev = await seedUser(db, 'member', '開発 花子');
		await seedUser(db, 'member', '佐藤 一郎');
		await seedUser(db, 'guest', '佐藤 一郎');
		const disabled = await seedUser(db, 'member', '無効 太郎');
		await db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, disabled.id));
		await db.batch([unknownUserInsert(db)]);
		await db.insert(invitation).values({
			id: 'inv1',
			email: 'yamada@example.com',
			role: 'member',
			name: '山田 太郎',
			tokenHash: 'h1',
			invitedBy: admin.id,
			expiresAt: new Date(Date.now() + 86_400_000)
		});
		const p = await plan([
			row({ assignee: '開発　花子', reporter: '佐藤一郎' }),
			row({
				assignee: '開発 花子',
				reporter: '山田 太郎',
				comments: [
					{ at: null, author: '架空商事 小林', body: 'a' },
					{ at: null, author: '無効 太郎', body: 'b' },
					{ at: null, author: '開発花子', body: 'c' }
				]
			})
		]);
		expect(p.people).toEqual([
			{
				name: '開発　花子',
				uses: { reporter: 0, assignee: 2, comment: 1 },
				userId: dev.id,
				match: 'auto'
			},
			{
				name: '佐藤一郎',
				uses: { reporter: 1, assignee: 0, comment: 0 },
				userId: null,
				match: 'ambiguous'
			},
			{
				name: '山田 太郎',
				uses: { reporter: 1, assignee: 0, comment: 0 },
				userId: null,
				match: 'pending'
			},
			{
				name: '架空商事 小林',
				uses: { reporter: 0, assignee: 0, comment: 1 },
				userId: null,
				match: 'none'
			},
			{
				name: '無効 太郎',
				uses: { reporter: 0, assignee: 0, comment: 1 },
				userId: null,
				match: 'none'
			}
		]);
		const ids = p.users.map((u) => u.id);
		expect(ids).not.toContain(disabled.id);
		expect(ids).not.toContain('unknown-user');
		expect(p.users.find((u) => u.id === member.id)).toMatchObject({ member: true });
		expect(p.users.find((u) => u.id === dev.id)).toMatchObject({ member: false });
		expect(p.users.find((u) => u.id === admin.id)).toMatchObject({ member: true });
	});

	it('同名のステータスがあればそちらを優先する', async () => {
		await db
			.insert(issueStatus)
			.values({ projectId, key: 'custom-1', name: '未対応', color: 'gray', position: 10 });
		await db.delete(issueStatus).where(eq(issueStatus.key, 'in_progress'));
		const p = await plan([row({ status: '未対応' }), row({ status: '処理中' })]);
		expect(p.created.statuses).toEqual(['処理中']);
	});

	it('新しく作るステータスを足すと PROJECT_STATUS_MAX 個を超える CSV は取り込めない', async () => {
		// 既定の 4 個に足して、上限ちょうどまでは作れる
		const names = (k: number) => Array.from({ length: k }, (_, i) => `状態${i + 1}`);
		const fits = names(PROJECT_STATUS_MAX - 4);
		const p = await plan(fits.map((status) => row({ status })));
		expect(p.created.statuses).toEqual(fits);
		await expect(
			plan(names(PROJECT_STATUS_MAX - 3).map((status) => row({ status })))
		).rejects.toMatchObject({
			code: 'validation',
			message: expect.stringContaining(
				`ステータスは1つのプロジェクトに${PROJECT_STATUS_MAX}個までです`
			)
		});
	});

	it('行のエラーを理由付きで返す', async () => {
		const p = await plan([
			row({ key: 'DEMO', keyId: null }),
			row({ key: 'DEMO-100', keyId: 100 }),
			row({ key: 'DEMO-100', keyId: 100 }),
			row({ title: 'あ'.repeat(201) }),
			row({ createdAt: null }),
			row({ startDate: '2024-02-30' }),
			row({ dueDate: '2024/13/01' }),
			row({ startDate: '2024-02-02', dueDate: '2024-02-01' }),
			row({ categories: ['あ'.repeat(51)] }),
			row({ description: 'あ'.repeat(50_000) }),
			row({ comments: [{ at: null, author: '', body: 'あ'.repeat(20_001) }] }),
			row({ title: 'あ'.repeat(200), startDate: '2024-02-29', dueDate: '2024-02-29' })
		]);
		expect(p.rowErrors.map((e) => [e.rowNumber, e.key, e.reason])).toEqual([
			[2, 'DEMO', 'キーの形式が正しくありません'],
			[4, 'DEMO-100', 'CSV 内でキーが重複しています'],
			[6, 'DEMO-5', '登録日の形式が正しくありません'],
			[7, 'DEMO-6', '開始日の形式が正しくありません'],
			[8, 'DEMO-7', '期限日の形式が正しくありません'],
			[9, 'DEMO-8', '開始日が期限日より後です'],
			[10, 'DEMO-9', '種別・カテゴリー・マイルストーン・状態の名前は50文字までです'],
			[11, 'DEMO-10', '詳細が50,000文字を超えています'],
			[12, 'DEMO-11', 'コメントが20,000文字を超えています']
		]);
		// 件名が 200 文字を超える行は、切り詰めて取り込む
		expect(p.issues).toBe(3);
		expect(p.longTitles).toEqual(['DEMO-4']);
	});

	it('取り込み済みのキーを返す（削除済みを含む）', async () => {
		await db.insert(issue).values({
			id: 'old',
			projectId,
			number: 1,
			title: 'old',
			reporterId: admin.id,
			position: 'a0',
			backlogKey: 'DEMO-1',
			deletedAt: new Date()
		});
		const p = await plan([row(), row()]);
		expect(p.alreadyImported).toEqual(['DEMO-1']);
		expect(p.firstNumber).toBe(2);
	});

	it('番号は Backlog のキーの番号をそのまま使い、使えないものだけ続きから振る', async () => {
		await db.insert(issue).values({
			id: 'x',
			projectId,
			number: 2,
			title: 'x',
			reporterId: admin.id,
			position: 'a0'
		});
		await db.update(project).set({ nextIssueNumber: 3 });
		const p = await plan([
			row({ key: 'DEMO-9', keyId: 9 }),
			row({ key: 'DEMO-2', keyId: 2 }),
			row({ key: 'OLD-3', keyId: 3 }),
			row({ key: 'DEMO-5', keyId: 5 })
		]);
		expect([p.firstNumber, p.lastNumber]).toEqual([5, 11]);
		expect(p.renumbered).toEqual([
			{ key: 'DEMO-2', number: 10, reason: 'taken' },
			{ key: 'OLD-3', number: 11, reason: 'key' }
		]);
	});

	it('上限を超えた入力は validation', async () => {
		await expect(plan(Array.from({ length: 501 }, () => row()))).rejects.toMatchObject({
			code: 'validation'
		});
		const comments = Array.from({ length: 2501 }, () => ({ at: null, author: '', body: 'x' }));
		await expect(plan([row({ comments }), row({ comments })])).rejects.toMatchObject({
			code: 'validation',
			message:
				'一度に取り込めるコメントは5,000件までです。Backlog で絞り込んで CSV を分けてください'
		});
	});
});

const autoPeople = (plan: IssueImportPlan) =>
	plan.people.map((x) => ({ name: x.name, userId: x.userId }));

describe('issue-import: run', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor;
	let suzuki: Actor;
	let dev: Actor;
	let projectId: string;

	beforeEach(async () => {
		n = 0;
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin', '管理者');
		suzuki = await seedUser(db, 'member', '鈴木 花子');
		dev = await seedUser(db, 'member', '開発 花子');
		({ id: projectId } = await seedProject(db, { key: 'DEMO', members: [suzuki] }));
	});

	const ctx = () => ctxOf(base, admin);
	async function run(rows: BacklogIssueRow[], people?: { name: string; userId: string | null }[]) {
		const plan = await planIssueImport(ctx(), 'DEMO', { rows });
		return importIssues(ctx(), 'DEMO', { rows, people: people ?? autoPeople(plan) });
	}
	async function issuesByKey() {
		const rows = await db.select().from(issue).where(eq(issue.projectId, projectId));
		return new Map(rows.map((r) => [r.backlogKey ?? r.title, r]));
	}
	const count = async (table: typeof category | typeof issueStatus | typeof issue) =>
		(await db.select().from(table)).length;

	it('固定の CSV を取り込むと、項目・人・親子・本文が対応付けられる', async () => {
		const result = await run(fixture('issues.csv'));
		expect(result).toEqual({
			issues: 6,
			comments: 5,
			firstNumber: 1,
			lastNumber: 6,
			skipped: 1,
			created: { statuses: 1, types: 1, categories: 3, milestones: 1 }
		});
		const byKey = await issuesByKey();
		const get = (k: string) => byKey.get(k)!;
		expect(
			['DEMO-1', 'DEMO-2', 'DEMO-3', 'DEMO-4', 'DEMO-5', 'DEMO-6'].map((k) => get(k).number)
		).toEqual([1, 2, 3, 4, 5, 6]);
		const categories = new Map((await db.select().from(category)).map((c) => [c.id, c.name]));
		const milestones = new Map((await db.select().from(milestone)).map((m) => [m.id, m.name]));
		const statuses = await db
			.select()
			.from(issueStatus)
			.where(eq(issueStatus.projectId, projectId))
			.orderBy(asc(issueStatus.position));

		const d1 = get('DEMO-1');
		expect(d1.categoryIds.map((id) => categories.get(id))).toEqual(['機能A', '確定度 60%']);
		expect(milestones.get(d1.milestoneId!)).toBe('v1.0');
		expect(d1).toMatchObject({
			status: 'todo',
			priority: 'medium',
			assigneeIds: [suzuki.id],
			reporterId: 'unknown-user',
			startDate: '2024-01-15',
			dueDate: '2024-01-31',
			parentId: null
		});
		expect(d1.description).toBe(
			'（Backlog: 山田 太郎）\n\n画面の要件:\n- メールアドレス\n- パスワード\n\n"引用符"とカンマ, を含む\n\n---\n\n- Backlog から移行: DEMO-1\n- マイルストーン（Backlog）: v1.1'
		);
		expect(d1.createdAt).toEqual(new Date(2024, 0, 10, 9, 15));
		expect(d1.updatedAt).toEqual(new Date(2024, 1, 1, 18, 0));

		const d2 = get('DEMO-2');
		expect(d2).toMatchObject({ parentId: d1.id, assigneeIds: [], status: 'in_progress' });
		expect(d2.description).toBe(
			'（Backlog: 架空商事 小林）\n\n---\n\n- Backlog から移行: DEMO-2\n- 担当者（Backlog）: 山田 太郎'
		);

		expect(get('DEMO-4')).toMatchObject({
			parentId: get('DEMO-5').id,
			status: 'in_review',
			priority: 'low',
			reporterId: dev.id
		});
		expect(get('DEMO-5')).toMatchObject({
			status: 'done',
			resolution: 'fixed',
			priority: 'high',
			assigneeIds: [dev.id],
			reporterId: suzuki.id
		});

		const d3 = get('DEMO-3');
		expect(d3.parentId).toBeNull();
		expect(d3).toMatchObject({ estimatedHours: 3, actualHours: 2.5 });
		expect(d3.description).toBe(
			[
				'---',
				[
					'- Backlog から移行: DEMO-3',
					'- 担当者（Backlog）: 髙田 一郎①',
					'- 親課題（Backlog）: DEMO-99',
					'- 発生バージョン: 1.0',
					'- 添付ファイル: 2 件（移行していません）'
				].join('\n')
			].join('\n\n')
		);
		expect(statuses.map((st) => st.name)).toEqual(['未着手', '進行中', 'レビュー', '保留', '完了']);
		expect(statuses.find((st) => st.name === '保留')!.key).toBe(d3.status);
		const comments3 = await db
			.select()
			.from(comment)
			.where(eq(comment.issueId, d3.id))
			.orderBy(asc(comment.createdAt), asc(comment.id));
		expect(comments3.map((c) => [c.authorId, c.body])).toEqual([
			[suzuki.id, 'よろしくお願いします'],
			['unknown-user', '（Backlog: 髙田 一郎①）\n\n調査が終わりました']
		]);
		expect(comments3[0].createdAt).toEqual(new Date(2024, 2, 1, 13, 20));

		expect(get('DEMO-6')).toMatchObject({ parentId: null });
		expect(get('DEMO-6').description).toContain('- 親課題（Backlog）: DEMO-2');

		const joined = await db
			.select()
			.from(projectMember)
			.where(eq(projectMember.projectId, projectId));
		expect(joined.map((m) => m.userId).sort()).toEqual([suzuki.id, dev.id].sort());
		expect(await db.select().from(notification)).toEqual([]);
		expect(await db.select().from(issueChange)).toEqual([]);
		expect(base.sent).toEqual([]);
		const [unknown] = await db.select().from(user).where(eq(user.id, 'unknown-user'));
		expect(unknown.name).toBe('不明なユーザー');
	});

	it('読めない時間は本文の移行情報に残す', async () => {
		await run([row({ estimatedHours: '3h', actualHours: '1.234' })]);
		const [d] = await db.select().from(issue).where(eq(issue.projectId, projectId));
		expect(d).toMatchObject({ estimatedHours: null, actualHours: null });
		expect(d.description).toContain('- 予定時間: 3h');
		expect(d.description).toContain('- 実績時間: 1.234');
	});

	it('Backlog の番号のまま取り込み、後から起票した課題は最大の番号の続きになる', async () => {
		const result = await run([
			row({ key: 'DEMO-3', keyId: 3 }),
			row({ key: 'DEMO-10', keyId: 10 })
		]);
		expect([result.firstNumber, result.lastNumber]).toEqual([3, 10]);
		const byKey = await issuesByKey();
		expect(byKey.get('DEMO-3')!.number).toBe(3);
		expect(byKey.get('DEMO-10')!.number).toBe(10);
		const [{ nextIssueNumber }] = await db.select().from(project);
		expect(nextIssueNumber).toBe(11);
		expect((await createIssue(ctx(), 'DEMO', { title: '新規' })).number).toBe(11);
	});

	it('課題がある既存のプロジェクトでは、使われている番号の課題だけ続きから振る', async () => {
		await createIssue(ctx(), 'DEMO', { title: '既存 1' });
		await createIssue(ctx(), 'DEMO', { title: '既存 2' });
		const result = await run([row(), row()]);
		expect([result.firstNumber, result.lastNumber]).toEqual([3, 4]);
		const byKey = await issuesByKey();
		expect(byKey.get('DEMO-1')!.number).toBe(3);
		expect(byKey.get('DEMO-2')!.number).toBe(4);
		expect(byKey.get('DEMO-1')!.position > byKey.get('既存 2')!.position).toBe(true);
		expect(byKey.get('DEMO-2')!.position > byKey.get('DEMO-1')!.position).toBe(true);
		const [{ nextIssueNumber }] = await db.select().from(project);
		expect(nextIssueNumber).toBe(5);
	});

	it('課題 40 件・コメント 120 件を取り込める', async () => {
		const comments = (i: number) =>
			[1, 2, 3].map((k) => ({ at: null, author: '', body: `コメント ${i}-${k}` }));
		const result = await run(Array.from({ length: 40 }, (_, i) => row({ comments: comments(i) })));
		expect([result.issues, result.comments]).toEqual([40, 120]);
		expect(await count(issue)).toBe(40);
		expect((await db.select().from(comment)).length).toBe(120);
	});

	it('件名が 200 文字を超える課題は、切り詰めて取り込み、元の件名を本文の末尾に残す', async () => {
		const long = 'あ'.repeat(198) + '😀😀'; // 202 文字（UTF-16）。199 文字目が絵文字の途中
		await run([row({ title: long }), row({ title: 'い'.repeat(200) })]);
		const byKey = await issuesByKey();
		const cut = byKey.get('DEMO-1')!;
		expect(cut.title).toBe('あ'.repeat(198) + '…');
		expect(cut.description).toContain(`- 件名（Backlog）: ${long}`);
		const kept = byKey.get('DEMO-2')!;
		expect(kept.title).toBe('い'.repeat(200));
		expect(kept.description).not.toContain('件名（Backlog）');
	});

	it('知らない列の値は本文末尾の移行情報に残し、複数行はリストの続きにする', async () => {
		await run([
			row({
				description: '本文',
				extra: [
					{ name: '顧客', value: '架空商事' },
					{ name: '見積額', value: '1,000\n\n税別' }
				]
			})
		]);
		const [{ description }] = await db.select().from(issue);
		expect(description).toBe(
			[
				'本文',
				'---',
				'- Backlog から移行: DEMO-1\n- 顧客: 架空商事\n- 見積額: 1,000\n\n  税別'
			].join('\n\n')
		);
	});

	describe('カスタム属性', () => {
		/** 重要度（単一リスト・出す種別なし）と数量（数値）を作る */
		async function setup(extra: Parameters<typeof createCustomField>[2][] = []) {
			await createCustomField(ctx(), 'DEMO', {
				name: '重要度',
				type: 'select',
				items: [{ name: '高' }, { name: '低' }]
			});
			await createCustomField(ctx(), 'DEMO', { name: '数量', type: 'number' });
			for (const e of extra) await createCustomField(ctx(), 'DEMO', e);
			return listCustomFields(ctx(), 'DEMO');
		}

		it('名前の合う列の値は属性に入り、入らない値と合わない列は本文の移行情報に残る', async () => {
			const [sev, qty] = await setup();
			const rows = [
				row({
					extra: [
						{ name: '重要度', value: '高' },
						{ name: '数量', value: '1,000' },
						{ name: 'メモ', value: 'x' }
					]
				})
			];
			const p = await planIssueImport(ctx(), 'DEMO', { rows });
			expect(p.customFieldColumns).toEqual(['重要度', '数量']);
			expect(p.extraColumns).toEqual(['数量', 'メモ']);
			await run(rows);
			const [one] = await db.select().from(issue);
			expect(one.customValues).toEqual({ [sev.id]: sev.items[0].id });
			expect(one.customValues).not.toHaveProperty(qty.id);
			expect(one.description).toContain('- 数量: 1,000');
			expect(one.description).toContain('- メモ: x');
			expect(one.description).not.toContain('- 重要度: 高');
		});

		it('読める数値は属性に入れる', async () => {
			const [, qty] = await setup();
			await run([row({ extra: [{ name: ' 数量 ', value: '12.5' }] })]);
			const [one] = await db.select().from(issue);
			expect(one.customValues).toEqual({ [qty.id]: 12.5 });
			expect(one.description).not.toContain('数量');
		});

		it('その課題の種別に出さない属性の値は本文に残す', async () => {
			const bug = (await listIssueTypes(ctx(), 'DEMO')).find((t) => t.name === 'バグ')!;
			const defs = await setup([{ name: '再現手順', type: 'text', issueTypeIds: [bug.id] }]);
			const steps = defs[2];
			await run([
				row({ title: 'バグ課題', type: 'バグ', extra: [{ name: '再現手順', value: 'A' }] }),
				row({ title: '種別なし', extra: [{ name: '再現手順', value: 'B' }] }),
				// この取り込みで作る種別には、出す種別を指定した属性は当たらない
				row({ title: '新種別', type: '調査', extra: [{ name: '再現手順', value: 'C' }] })
			]);
			const byTitle = new Map((await db.select().from(issue)).map((i) => [i.title, i]));
			expect(byTitle.get('バグ課題')!.customValues).toEqual({ [steps.id]: 'A' });
			expect(byTitle.get('バグ課題')!.description).not.toContain('- 再現手順');
			expect(byTitle.get('種別なし')!.customValues).toEqual({});
			expect(byTitle.get('種別なし')!.description).toContain('- 再現手順: B');
			expect(byTitle.get('新種別')!.customValues).toEqual({});
			expect(byTitle.get('新種別')!.description).toContain('- 再現手順: C');
		});

		it('取り込みでは必須を確かめない', async () => {
			await setup([{ name: '必須の項目', type: 'text', required: true }]);
			await run([row()]);
			const [one] = await db.select().from(issue);
			expect(one.customValues).toEqual({});
		});

		it('複数リストは空白入りの `A, B` も選択肢として読み、選択肢にない名前は本文に残す', async () => {
			const defs = await setup([
				{ name: '確認', type: 'multiSelect', items: [{ name: 'A' }, { name: 'B' }] }
			]);
			const check = defs[2];
			await run([
				row({ title: '読める', extra: [{ name: '確認', value: 'A, B' }] }),
				row({ title: '読めない', extra: [{ name: '確認', value: 'A,Z' }] })
			]);
			const byTitle = new Map((await db.select().from(issue)).map((i) => [i.title, i]));
			expect(byTitle.get('読める')!.customValues).toEqual({
				[check.id]: check.items.map((it) => it.id)
			});
			expect(byTitle.get('読めない')!.customValues).toEqual({});
			expect(byTitle.get('読めない')!.description).toContain('- 確認: A,Z');
		});
	});

	it('分けて取り込むと、前回の課題を親にし、子課題の子にはしない', async () => {
		await run(fixture('issues.csv'));
		const result = await run(fixture('issues-2.csv'));
		expect([result.firstNumber, result.lastNumber]).toEqual([8, 9]);
		const byKey = await issuesByKey();
		expect(byKey.get('DEMO-8')!.parentId).toBe(byKey.get('DEMO-1')!.id);
		expect(byKey.get('DEMO-9')!.parentId).toBeNull();
		expect(byKey.get('DEMO-9')!.description).toContain('- 親課題（Backlog）: DEMO-2');
	});

	it('後の範囲を先に取り込んでも、番号は Backlog のまま', async () => {
		await run(fixture('issues-2.csv'));
		await run(fixture('issues.csv'));
		const numbers = [...(await issuesByKey()).entries()]
			.map(([k, i]) => [k, i.number])
			.sort((a, b) => Number(a[1]) - Number(b[1]));
		expect(numbers).toEqual([
			['DEMO-1', 1],
			['DEMO-2', 2],
			['DEMO-3', 3],
			['DEMO-4', 4],
			['DEMO-5', 5],
			['DEMO-6', 6],
			['DEMO-8', 8],
			['DEMO-9', 9]
		]);
		const [{ nextIssueNumber }] = await db.select().from(project);
		expect(nextIssueNumber).toBe(10);
	});

	it('取り込み済みのキーがあれば何も書かない', async () => {
		await run(fixture('issues.csv'));
		const before = [await count(issue), await count(category)];
		await expect(run(fixture('issues.csv'))).rejects.toMatchObject({
			code: 'conflict',
			message: expect.stringContaining('既に取り込んだ課題があります: DEMO-1、DEMO-2')
		});
		expect([await count(issue), await count(category)]).toEqual(before);
	});

	/** batch の直前に race を走らせる db（確認の後に別の操作が済んだ状況を作る） */
	const racingDb = (race: () => Promise<unknown>) =>
		new Proxy(db, {
			get(target, prop, receiver) {
				if (prop === 'batch') {
					return async (stmts: Parameters<DB['batch']>[0]) => {
						await race();
						return target.batch(stmts);
					};
				}
				const value = Reflect.get(target, prop, receiver);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});

	it('検査の後に別の取り込みが済んだら、一意インデックスで止めて何も残さない', async () => {
		const rows = fixture('issues.csv');
		const plan = await planIssueImport(ctx(), 'DEMO', { rows });
		const racing = racingDb(() =>
			db.insert(issue).values({
				id: 'racer',
				projectId,
				number: 99,
				title: 'racer',
				reporterId: admin.id,
				position: 'z0',
				backlogKey: 'DEMO-3'
			})
		);
		const statusesBefore = await count(issueStatus);
		await expect(
			importIssues({ ...ctx(), db: racing }, 'DEMO', { rows, people: autoPeople(plan) })
		).rejects.toMatchObject({
			code: 'conflict',
			message: '既に取り込んだ課題があります。CSV を読み込み直してください'
		});
		expect(await count(issue)).toBe(1);
		expect(await count(category)).toBe(0);
		expect(await count(issueStatus)).toBe(statusesBefore);
		expect(await db.select().from(user).where(eq(user.id, 'unknown-user'))).toEqual([]);
		const joined = await db.select().from(projectMember).where(eq(projectMember.userId, dev.id));
		expect(joined).toEqual([]);
	});

	it.each([
		{
			label: '種別',
			add: (name: string) =>
				db.insert(issueType).values({ id: 'racer', projectId, name, position: 99 }),
			name: (p: IssueImportPlan) => p.created.types[0]
		},
		{
			label: 'カテゴリー',
			add: (name: string) => db.insert(category).values({ id: 'racer', projectId, name }),
			name: (p: IssueImportPlan) => p.created.categories[0]
		},
		{
			label: 'マイルストーン',
			add: (name: string) => db.insert(milestone).values({ id: 'racer', projectId, name }),
			name: (p: IssueImportPlan) => p.created.milestones[0]
		}
	])(
		'確認の後に同じ名前の $label が追加されたら、何も書かずにそう伝える',
		async ({ label, add, name }) => {
			const rows = fixture('issues.csv');
			const plan = await planIssueImport(ctx(), 'DEMO', { rows });
			const racing = racingDb(() => add(name(plan)));
			await expect(
				importIssues({ ...ctx(), db: racing }, 'DEMO', { rows, people: autoPeople(plan) })
			).rejects.toMatchObject({
				code: 'conflict',
				message: `取り込み中に同じ名前の${label}が追加されたため、何も書き込んでいません。CSV を読み込み直してください`
			});
			expect(await count(issue)).toBe(0);
		}
	);

	it('確認の後に同じ番号の課題が起票されたら、何も書かずにそう伝える', async () => {
		const rows = fixture('issues.csv');
		const plan = await planIssueImport(ctx(), 'DEMO', { rows });
		const racing = racingDb(() => createIssue(ctx(), 'DEMO', { title: '割り込み' }));
		await expect(
			importIssues({ ...ctx(), db: racing }, 'DEMO', { rows, people: autoPeople(plan) })
		).rejects.toMatchObject({
			code: 'conflict',
			message:
				'取り込み中に課題が起票されたため、何も書き込んでいません。CSV を読み込み直してください'
		});
		expect(await count(issue)).toBe(1);
	});

	it('対応先を手で選べ、候補にない人は validation', async () => {
		const rows = fixture('issues.csv');
		const plan = await planIssueImport(ctx(), 'DEMO', { rows });
		const people = autoPeople(plan).map((x) =>
			x.name === '架空商事 小林' ? { ...x, userId: admin.id } : x
		);
		const disabled = await seedUser(db, 'member', '無効');
		await db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, disabled.id));
		await expect(
			importIssues(ctx(), 'DEMO', {
				rows,
				people: people.map((x) => (x.name === '山田 太郎' ? { ...x, userId: disabled.id } : x))
			})
		).rejects.toMatchObject({
			code: 'validation',
			message: '対応先のユーザーが見つかりません（山田 太郎）'
		});
		await importIssues(ctx(), 'DEMO', { rows, people });
		const d2 = (await issuesByKey()).get('DEMO-2')!;
		expect(d2.reporterId).toBe(admin.id);
		expect(d2.description).not.toContain('（Backlog:');
	});

	it('取り込める課題がなければ validation', async () => {
		await expect(run([row({ title: '' })])).rejects.toMatchObject({
			code: 'validation',
			message: '取り込める課題がありません'
		});
	});

	it('同じミリ秒に作ったカテゴリーも、作った順に並ぶ', async () => {
		await run(fixture('issues.csv'));
		expect((await listCategories(ctx(), 'DEMO')).map((c) => c.name)).toEqual([
			'機能A',
			'確定度 60%',
			'機能B'
		]);
	});

	it('新しく作るマイルストーンに、確認画面で入れたリリース予定日を付ける', async () => {
		const rows = fixture('issues.csv'); // DEMO-1・DEMO-2 のマイルストーンは v1.0
		const plan = await planIssueImport(ctx(), 'DEMO', { rows });
		expect(plan.created.milestones).toEqual(['v1.0']);
		await importIssues(ctx(), 'DEMO', {
			rows,
			people: autoPeople(plan),
			milestones: [{ name: 'v1.0', releaseDate: '2026-12-15' }]
		});
		const [m] = await db.select().from(milestone).where(eq(milestone.projectId, projectId));
		expect(m).toMatchObject({ name: 'v1.0', releaseDate: '2026-12-15' });
	});

	it('空の日付は日付なしにし、計画にない名前の日付は無視する', async () => {
		const rows = [row({ milestones: ['v2.0'] }), row({ milestones: ['v3.0'] })];
		await importIssues(ctx(), 'DEMO', {
			rows,
			people: [],
			milestones: [
				{ name: 'v2.0', releaseDate: '' },
				{ name: 'v3.0', releaseDate: '2027-01-31' },
				{ name: 'v9.9', releaseDate: '2027-03-01' }
			]
		});
		const ms = await db
			.select({ name: milestone.name, releaseDate: milestone.releaseDate })
			.from(milestone)
			.where(eq(milestone.projectId, projectId))
			.orderBy(asc(milestone.name));
		expect(ms).toEqual([
			{ name: 'v2.0', releaseDate: null },
			{ name: 'v3.0', releaseDate: '2027-01-31' }
		]);
	});

	it('既にあるマイルストーンの日付は書き換えない', async () => {
		// 確認画面の後に設定画面で同名のマイルストーンが作られた場合も、ここに当たる
		await db
			.insert(milestone)
			.values({ id: 'm-existing', projectId, name: 'v1.0', releaseDate: '2026-11-30' });
		await importIssues(ctx(), 'DEMO', {
			rows: [row({ milestones: ['v1.0'] })],
			people: [],
			milestones: [{ name: 'v1.0', releaseDate: '2026-12-15' }]
		});
		const ms = await db.select().from(milestone).where(eq(milestone.projectId, projectId));
		expect(ms).toHaveLength(1);
		expect(ms[0]).toMatchObject({ id: 'm-existing', releaseDate: '2026-11-30' });
		expect((await issuesByKey()).get('DEMO-1')!.milestoneId).toBe('m-existing');
	});

	it('リリース予定日が暦にない日付なら validation で、何も書かない', async () => {
		await expect(
			importIssues(ctx(), 'DEMO', {
				rows: [row({ milestones: ['v1.0'] })],
				people: [],
				milestones: [{ name: 'v1.0', releaseDate: '2026-02-30' }]
			})
		).rejects.toMatchObject({ code: 'validation', message: '日付の形式が正しくありません' });
		expect(await count(issue)).toBe(0);
		expect((await db.select().from(milestone)).length).toBe(0);
	});
});
