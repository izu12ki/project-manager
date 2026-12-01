import { beforeEach, describe, expect, it } from 'vitest';
import { HOURS_MESSAGE } from '#lib/hours.ts';
import type { DB } from '../db';
import { category, milestone } from '../db/schema';
import {
	createTestBase,
	createTestDb,
	ctxOf,
	roundTrips,
	seedProject,
	seedUser
} from '../test-utils';
import {
	getApiIssue,
	getProjectDetail,
	listApiIssues,
	parseApiListFilters,
	listProjectSummaries,
	toBulkServiceInput,
	toServiceInput
} from './api-views';
import {
	createCustomField,
	deleteCustomField,
	listCustomFields,
	updateCustomField
} from './custom-fields';
import { createIssue, deleteIssue, listIssueChanges, updateIssue } from './issues';

let db: DB;
let base: ReturnType<typeof createTestBase>;

beforeEach(async () => {
	db = await createTestDb();
	base = createTestBase(db);
});

describe('api views', () => {
	it('プロジェクト詳細にステータス・種別・カテゴリ・マイルストーン・メンバーが入り、メールアドレスは応答のどこにも含まれない', async () => {
		const admin = await seedUser(db, 'admin', 'Alice');
		const member = await seedUser(db, 'member', 'Bob');
		const { id } = await seedProject(db, { members: [member] });
		await db.insert(category).values({ id: 'c1', projectId: id, name: 'UI' });
		await db
			.insert(milestone)
			.values({ id: 'm1', projectId: id, name: 'v1', releaseDate: '2026-12-01' });
		const d = await getProjectDetail(ctxOf(base, admin), 'ACME');
		expect(d.key).toBe('ACME');
		expect(d.archived).toBe(false);
		expect(d.url).toBe('http://localhost:5173/projects/ACME');
		expect(d.timelineUrl).toBe('http://localhost:5173/projects/ACME/timeline');
		expect(d.statuses.length).toBeGreaterThan(0);
		expect(d.types.length).toBeGreaterThan(0);
		expect(d.categories).toEqual([{ id: 'c1', name: 'UI' }]);
		expect(d.milestones).toEqual([
			{ id: 'm1', name: 'v1', releaseDate: '2026-12-01', completed: false }
		]);
		expect(d.members.map((m) => m.name).sort()).toEqual(['Alice', 'Bob']);
		expect(JSON.stringify(d)).not.toContain('@');
	});

	it('一覧はキー・名前・アーカイブ・URL だけを返す', async () => {
		const admin = await seedUser(db, 'admin');
		await seedProject(db, { key: 'AAA', name: 'A', archived: true });
		const list = await listProjectSummaries(ctxOf(base, admin));
		expect(list).toEqual([
			{ key: 'AAA', name: 'A', archived: true, url: 'http://localhost:5173/projects/AAA' }
		]);
	});
});

describe('api issues', () => {
	it('limit/offset でページングでき、total は絞り込み後の件数', async () => {
		const admin = await seedUser(db, 'admin');
		await seedProject(db);
		const ctx = ctxOf(base, admin);
		for (const title of ['a', 'b', 'c']) await createIssue(ctx, 'ACME', { title });
		await createIssue(ctx, 'ACME', { title: 'x', priority: 'high' });
		const page = await listApiIssues(ctx, 'ACME', new URLSearchParams('limit=2&offset=1'));
		expect(page.total).toBe(4);
		expect(page.limit).toBe(2);
		expect(page.offset).toBe(1);
		expect(page.items.map((i) => i.key)).toEqual(['ACME-3', 'ACME-2']);
		const filtered = await listApiIssues(ctx, 'ACME', new URLSearchParams('q=x&limit=1'));
		expect(filtered.total).toBe(1);
		expect(filtered.items[0].url).toBe('http://localhost:5173/projects/ACME/issues/4');
		expect(JSON.stringify(page)).not.toContain('@');
	});

	it('ページの分と件数を、プロジェクトの確認と合わせて D1 への 1 往復で読む', async () => {
		const member = await seedUser(db, 'member');
		await seedProject(db, { members: [member] });
		const ctx = ctxOf(base, member);
		for (const title of ['a', 'b', 'c', 'd']) await createIssue(ctx, 'ACME', { title });
		const before = roundTrips(db);
		const page = await listApiIssues(
			ctx,
			'ACME',
			new URLSearchParams('status=todo&limit=2&offset=2')
		);
		expect(roundTrips(db) - before).toBe(1);
		expect(page.items.map((i) => i.number)).toEqual([2, 1]);
		expect(page.total).toBe(4);
	});

	it('offset が件数を超えると items は空で total はそのまま。参加していないプロジェクトは not_found', async () => {
		const admin = await seedUser(db, 'admin');
		const member = await seedUser(db, 'member');
		await seedProject(db);
		await createIssue(ctxOf(base, admin), 'ACME', { title: 'a' });
		const page = await listApiIssues(ctxOf(base, admin), 'ACME', new URLSearchParams('offset=5'));
		expect(page).toMatchObject({ items: [], total: 1, offset: 5 });
		await expect(
			listApiIssues(ctxOf(base, member), 'ACME', new URLSearchParams())
		).rejects.toMatchObject({ code: 'not_found' });
	});

	it('limit=1000 は validation', async () => {
		const admin = await seedUser(db, 'admin');
		await seedProject(db);
		await expect(
			listApiIssues(ctxOf(base, admin), 'ACME', new URLSearchParams('limit=1000'))
		).rejects.toMatchObject({ code: 'validation', fields: { limit: expect.any(Array) } });
	});

	it('課題の応答は categoryIds を返し、categoryId で絞り込める', async () => {
		const admin = await seedUser(db, 'admin');
		const { id } = await seedProject(db);
		const ctx = ctxOf(base, admin);
		await db.insert(category).values([
			{ id: 'c1', projectId: id, name: 'A', createdAt: new Date(1) },
			{ id: 'c2', projectId: id, name: 'B', createdAt: new Date(2) }
		]);
		await createIssue(ctx, 'ACME', { title: 'a', categoryIds: ['c2', 'c1'] });
		await createIssue(ctx, 'ACME', { title: 'b' });
		const numbers = async (q: string) =>
			(await listApiIssues(ctx, 'ACME', new URLSearchParams(q))).items.map((i) => i.number);

		const all = await listApiIssues(ctx, 'ACME', new URLSearchParams());
		expect(all.items.map((i) => i.categoryIds)).toEqual([[], ['c1', 'c2']]);
		expect(all.items[0]).not.toHaveProperty('categoryId');
		expect(await numbers('categoryId=c2')).toEqual([1]);
		expect(await numbers('categoryId=none')).toEqual([2]);
		expect((await getApiIssue(ctx, 'ACME', 1)).categoryIds).toEqual(['c1', 'c2']);
	});

	it('同じ名前の繰り返しで複数指定でき、1 つだけの書き方も使える', async () => {
		const admin = await seedUser(db, 'admin');
		const a = await seedUser(db, 'member', 'A');
		const b = await seedUser(db, 'member', 'B');
		await seedProject(db, { members: [a, b] });
		await createIssue(ctxOf(base, a), 'ACME', { title: '1', assigneeIds: [a.id] });
		await createIssue(ctxOf(base, b), 'ACME', {
			title: '2',
			assigneeIds: [b.id],
			priority: 'high',
			dueDate: '2026-11-10'
		});
		await createIssue(ctxOf(base, a), 'ACME', { title: '3', status: 'done' });
		const ctx = ctxOf(base, admin);
		const list = async (q: string) => {
			const r = await listApiIssues(ctx, 'ACME', new URLSearchParams(q));
			expect(r.total, q).toBe(r.items.length);
			return r.items.map((i) => i.number);
		};
		expect(await list(`assigneeId=${a.id}&assigneeId=${b.id}`)).toEqual([2, 1]);
		expect(await list(`assigneeId=${a.id}`)).toEqual([1]);
		expect(await list(`reporterId=${a.id}`)).toEqual([3, 1]);
		expect(await list('priority=high&priority=none')).toEqual([3, 2, 1]);
		expect(await list('priority=high')).toEqual([2]);
		expect(await list('status=open&due=none')).toEqual([1]);
		expect(await list('status=todo&status=done')).toEqual([3, 2, 1]);
		expect(await list('dueTo=2026-11-10')).toEqual([2]);
		expect(await list('due=overdue')).toEqual([2]);
		// 担当者・登録者で絞るときも limit・offset でページを送れ、total は絞り込み後の件数
		const paged = await listApiIssues(
			ctx,
			'ACME',
			new URLSearchParams(`reporterId=${a.id}&limit=1&offset=1`)
		);
		expect(paged.items.map((i) => i.number)).toEqual([1]);
		expect(paged.total).toBe(2);
		const before = roundTrips(db);
		await listApiIssues(ctx, 'ACME', new URLSearchParams(`assigneeId=${a.id}&assigneeId=${b.id}`));
		expect(roundTrips(db) - before).toBe(1);
	});

	it('不正な priority・due・日付、100 個超、due=range 以外の日付は validation', async () => {
		const admin = await seedUser(db, 'admin');
		await seedProject(db);
		const ctx = ctxOf(base, admin);
		const cases: [string, string][] = [
			[
				'priority=bogus',
				'priority は none・low・medium・high・urgent のいずれかで指定してください'
			],
			['due=later', 'due は overdue・week・month・range・none のいずれかで指定してください'],
			['due=range&dueFrom=2026-02-30', 'dueFrom・dueTo は YYYY-MM-DD の日付で指定してください'],
			['dueTo=2026/11/30', 'dueFrom・dueTo は YYYY-MM-DD の日付で指定してください'],
			['due=week&dueTo=2026-11-30', 'dueFrom・dueTo は due=range のときだけ指定できます'],
			[
				Array.from({ length: 101 }, (_, i) => `assigneeId=u${i}`).join('&'),
				'assigneeId は 100 個まで指定できます'
			],
			[
				Array.from({ length: 101 }, (_, i) => `status=s${i}`).join('&'),
				'status は 100 個まで指定できます'
			]
		];
		for (const [q, message] of cases)
			await expect(
				listApiIssues(ctx, 'ACME', new URLSearchParams(q)),
				q.slice(0, 40)
			).rejects.toMatchObject({ code: 'validation', message });
	});

	it('空の値は、どの項目も指定しなかったのと同じ（400 にしない）', () => {
		const parse = (q: string) => parseApiListFilters(new URLSearchParams(q), '2026-11-29');
		expect(parse('priority=&assigneeId=&status=&due=&dueFrom=&dueTo=')).toEqual({});
		expect(parse('priority=&priority=high')).toEqual({ priorities: ['high'] });
		expect(parse('due=week&dueFrom=&dueTo=')).toEqual({
			due: { kind: 'week', from: '2026-11-23', to: '2026-11-29' }
		});
	});

	it('parseApiListFilters は dueFrom だけで range になる', () => {
		expect(parseApiListFilters(new URLSearchParams('dueFrom=2026-11-01'), '2026-11-29')).toEqual({
			due: { kind: 'range', from: '2026-11-01' }
		});
		expect(parseApiListFilters(new URLSearchParams('due=week'), '2026-11-29')).toEqual({
			due: { kind: 'week', from: '2026-11-23', to: '2026-11-29' }
		});
	});

	it('削除済み課題の取得は not_found', async () => {
		const admin = await seedUser(db, 'admin');
		await seedProject(db);
		const ctx = ctxOf(base, admin);
		await createIssue(ctx, 'ACME', { title: 'a' });
		expect((await getApiIssue(ctx, 'ACME', 1)).description).toBe('');
		await deleteIssue(ctx, 'ACME', 1);
		await expect(getApiIssue(ctx, 'ACME', 1)).rejects.toMatchObject({ code: 'not_found' });
	});

	it("toServiceInput は null を '' にし、undefined のキーは残さない", () => {
		expect(toServiceInput({ dueDate: null, title: 'a', status: undefined }, 'create')).toEqual({
			dueDate: '',
			title: 'a'
		});
		expect(toServiceInput('str', 'create')).toBe('str');
	});

	it('toServiceInput は許可リスト外のキーを 400 にする。resolution は更新のみ可', () => {
		expect(() => toServiceInput({ title: 'a', foo: 1, bar: 2 }, 'create')).toThrowError(
			expect.objectContaining({
				code: 'validation',
				fields: { foo: ['不明な項目です'], bar: ['不明な項目です'] }
			})
		);
		expect(() => toServiceInput({ resolution: 'fixed' }, 'create')).toThrowError(
			expect.objectContaining({ fields: { resolution: ['不明な項目です'] } })
		);
		expect(toServiceInput({ resolution: 'fixed' }, 'update')).toEqual({ resolution: 'fixed' });
		expect(() => toServiceInput({ number: 1 }, 'update')).toThrowError(
			expect.objectContaining({ fields: { number: ['不明な項目です'] } })
		);
	});

	it('categoryIds を受け付け、旧 categoryId は不明な項目として 400 にする', () => {
		expect(toServiceInput({ categoryIds: null }, 'update')).toEqual({ categoryIds: '' });
		expect(toServiceInput({ categoryIds: ['c1'] }, 'create')).toEqual({ categoryIds: ['c1'] });
		expect(() => toServiceInput({ categoryId: 'c1' }, 'create')).toThrowError(
			expect.objectContaining({ code: 'validation', fields: { categoryId: ['不明な項目です'] } })
		);
		expect(() =>
			toBulkServiceInput({ items: [{ title: 'a', categoryId: 'c1' }] }, 'create')
		).toThrowError(
			expect.objectContaining({ fields: { 'items.0.categoryId': ['不明な項目です'] } })
		);
		expect(() =>
			toBulkServiceInput({ items: [{ number: 1, categoryId: null }] }, 'bulkUpdate')
		).toThrowError(
			expect.objectContaining({ fields: { 'items.0.categoryId': ['不明な項目です'] } })
		);
	});

	it('toBulkServiceInput は全要素の不明キーを集める。number は更新のみ可', () => {
		expect(() =>
			toBulkServiceInput(
				{
					items: [{ title: 'a', x: 1 }, { title: 'b' }, { title: 'c', resolution: 'fixed' }],
					y: 1
				},
				'create'
			)
		).toThrowError(
			expect.objectContaining({
				code: 'validation',
				fields: {
					y: ['不明な項目です'],
					'items.0.x': ['不明な項目です'],
					'items.2.resolution': ['不明な項目です']
				}
			})
		);
		expect(toBulkServiceInput({ items: [{ number: 1, dueDate: null }] }, 'bulkUpdate')).toEqual({
			items: [{ number: 1, dueDate: '' }]
		});
		expect(() => toBulkServiceInput({ items: [{ number: 1 }] }, 'create')).toThrowError(
			expect.objectContaining({ fields: { 'items.0.number': ['不明な項目です'] } })
		);
	});

	it('課題の応答に estimatedHours・actualHours。PATCH の null で未設定に戻す', async () => {
		const admin = await seedUser(db, 'admin');
		await seedProject(db);
		const ctx = ctxOf(base, admin);
		await createIssue(ctx, 'ACME', toServiceInput({ title: 'a', estimatedHours: 3 }, 'create'));
		expect(await getApiIssue(ctx, 'ACME', 1)).toMatchObject({
			estimatedHours: 3,
			actualHours: null
		});
		expect((await listApiIssues(ctx, 'ACME', new URLSearchParams())).items[0]).toMatchObject({
			estimatedHours: 3,
			actualHours: null
		});
		await updateIssue(
			ctx,
			'ACME',
			1,
			toServiceInput({ estimatedHours: null, actualHours: 1.5 }, 'update')
		);
		expect(await getApiIssue(ctx, 'ACME', 1)).toMatchObject({
			estimatedHours: null,
			actualHours: 1.5
		});
		expect(() =>
			toBulkServiceInput({ items: [{ number: 1, actualHours: 1 }] }, 'bulkUpdate')
		).not.toThrow();
	});

	it('空白だけの estimatedHours は 400 で、値は消えない', async () => {
		const admin = await seedUser(db, 'admin');
		await seedProject(db);
		const ctx = ctxOf(base, admin);
		await createIssue(ctx, 'ACME', { title: 'a', estimatedHours: 3 });
		await expect(
			updateIssue(ctx, 'ACME', 1, toServiceInput({ estimatedHours: '  ' }, 'update'))
		).rejects.toMatchObject({ code: 'validation', fields: { estimatedHours: [HOURS_MESSAGE] } });
		expect((await getApiIssue(ctx, 'ACME', 1)).estimatedHours).toBe(3);
	});

	it('PATCH で dueDate: null を送ると期限が空になり、変更履歴の actor がキーの持ち主', async () => {
		const admin = await seedUser(db, 'admin');
		await seedProject(db);
		const ctx = ctxOf(base, admin);
		await createIssue(ctx, 'ACME', { title: 'a', dueDate: '2026-12-31' });
		await updateIssue(ctx, 'ACME', 1, toServiceInput({ dueDate: null }, 'update'));
		expect((await getApiIssue(ctx, 'ACME', 1)).dueDate).toBeNull();
		const changes = await listIssueChanges(ctx, 'ACME', 1);
		expect(changes.at(-1)?.actorId).toBe(admin.id);
	});
});

describe('api custom fields', () => {
	/** 単一リスト sev（a・b）とテキスト env を作り、選択肢の ID を返す */
	async function setup() {
		const admin = await seedUser(db, 'admin');
		await seedProject(db);
		const ctx = ctxOf(base, admin);
		await createCustomField(ctx, 'ACME', {
			name: '重要度',
			type: 'select',
			description: '説明',
			items: [{ name: 'a' }, { name: 'b' }]
		});
		await createCustomField(ctx, 'ACME', { name: '環境', type: 'text' });
		const [sev, env] = await listCustomFields(ctx, 'ACME');
		return { ctx, sev, env, a: sev.items[0].id };
	}

	it('プロジェクトの詳細に customFields（設定の順、type は API の名前）', async () => {
		const { ctx, sev, env } = await setup();
		const d = await getProjectDetail(ctx, 'ACME');
		expect(d.customFields).toEqual([
			{
				id: sev.id,
				name: '重要度',
				type: 'select',
				description: '説明',
				required: false,
				issueTypeIds: [],
				items: sev.items
			},
			{
				id: env.id,
				name: '環境',
				type: 'text',
				description: '',
				required: false,
				issueTypeIds: [],
				items: []
			}
		]);
	});

	it('課題の customFields は出す属性だけ。消した選択肢は出ない', async () => {
		const { ctx, sev, a } = await setup();
		await createIssue(
			ctx,
			'ACME',
			toServiceInput({ title: 'x', customFields: { [sev.id]: a } }, 'create')
		);
		const list = async () => (await listApiIssues(ctx, 'ACME', new URLSearchParams())).items[0];
		expect((await getApiIssue(ctx, 'ACME', 1)).customFields).toEqual({ [sev.id]: a });
		expect((await list()).customFields).toEqual({ [sev.id]: a });
		await updateCustomField(ctx, 'ACME', sev.id, {
			name: '重要度',
			items: [{ id: sev.items[1].id, name: 'b' }]
		});
		expect((await getApiIssue(ctx, 'ACME', 1)).customFields).toEqual({});
		expect((await list()).customFields).toEqual({});
		await deleteCustomField(ctx, 'ACME', sev.id);
		expect((await getApiIssue(ctx, 'ACME', 1)).customFields).toEqual({});
	});

	it('PATCH の customFields は送ったキーだけ変える。null で未設定に戻す', async () => {
		const { ctx, sev, env, a } = await setup();
		await createIssue(
			ctx,
			'ACME',
			toServiceInput({ title: 'x', customFields: { [sev.id]: a, [env.id]: 'prod' } }, 'create')
		);
		await updateIssue(
			ctx,
			'ACME',
			1,
			toServiceInput({ customFields: { [env.id]: null } }, 'update')
		);
		expect((await getApiIssue(ctx, 'ACME', 1)).customFields).toEqual({ [sev.id]: a });
		await expect(
			updateIssue(ctx, 'ACME', 1, toServiceInput({ customFields: null }, 'update'))
		).rejects.toMatchObject({ code: 'validation' });
	});
});
