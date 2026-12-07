import type { Client, InArgs } from '@libsql/client';
import { eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseListFilters } from '#lib/issue-filters.ts';
import { parseIssueSort } from '#lib/issue-sort.ts';
import { todayJst } from '#lib/labels.ts';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { attachment, issue } from '../db/schema';
import { AppError } from '../errors';
import {
	createTestBase,
	createTestDb,
	ctxOf,
	roundTrips,
	seedProject,
	seedUser
} from '../test-utils';
import { addComment } from './comments';
import {
	createCategory,
	createMilestone,
	createStatus,
	listCategories,
	listIssueTypes,
	listMilestones,
	listStatuses
} from './issue-fields';
import {
	exportCommentsQuery,
	exportIssuesQuery,
	getExportComments,
	getExportCustomFields,
	getExportIssues,
	listExportIssueIds
} from './issue-export';
import { getIssueListRows } from './issue-list';
import { updateHeavyOpsPolicy } from './instance-settings';
import { createCustomField, listCustomFields } from './custom-fields';
import { createIssue, deleteIssue } from './issues';

describe('issue-export', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, member: Actor, guest: Actor, viewer: Actor, outsider: Actor;
	let acmeId: string;
	/** 課題の ID（キーは 'ACME-1' など） */
	const idOf: Record<string, string> = {};
	const as = (a: Actor) => ctxOf(base, a);
	const numberOf = (id: string) =>
		Number(
			Object.entries(idOf)
				.find(([, v]) => v === id)?.[0]
				.split('-')[1]
		);

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin', '管理 太郎');
		member = await seedUser(db, 'member', '開発 花子');
		guest = await seedUser(db, 'guest', '顧客 次郎');
		viewer = await seedUser(db, 'viewer', '閲覧 三郎');
		outsider = await seedUser(db, 'member', '別 四郎');
		({ id: acmeId } = await seedProject(db, { key: 'ACME', members: [member, guest, viewer] }));
		await seedProject(db, { key: 'OTHER', members: [outsider] });

		await createCategory(as(admin), 'ACME', { name: 'カテゴリーA' });
		await createCategory(as(admin), 'ACME', { name: 'カテゴリーB' });
		await createMilestone(as(admin), 'ACME', { name: 'v1' });
		await createStatus(as(admin), 'ACME', { name: '確認待ち', color: 'teal' });
		const [catA, catB] = await listCategories(as(admin), 'ACME');
		const [ms] = await listMilestones(as(admin), 'ACME');
		const [, bugType] = await listIssueTypes(as(admin), 'ACME');
		const custom = (await listStatuses(as(admin), 'ACME')).find((s) => s.name === '確認待ち');

		await createIssue(as(outsider), 'OTHER', { title: '別プロジェクトの課題' });
		await createIssue(as(member), 'ACME', {
			title: '見積の作成',
			description: '1 行目\n2 行目',
			assigneeIds: [guest.id, member.id],
			categoryIds: [catB.id, catA.id],
			milestoneId: ms.id,
			typeId: bugType.id,
			priority: 'high',
			startDate: '2026-11-01',
			dueDate: '2099-11-30',
			estimatedHours: 3,
			actualHours: 2.5
		});
		await createIssue(as(guest), 'ACME', {
			title: '一覧の表示',
			status: 'in_progress',
			dueDate: '2000-01-10'
		});
		await createIssue(as(member), 'ACME', {
			title: '子課題',
			parentNumber: 1,
			status: custom?.key,
			assigneeIds: [member.id]
		});
		await createIssue(as(member), 'ACME', { title: '完了した課題', status: 'done' });
		await createIssue(as(member), 'ACME', { title: '消す課題' });
		await deleteIssue(as(member), 'ACME', 5);

		await addComment(as(member), 'ACME', 1, { body: '1 件目' });
		await addComment(as(guest), 'ACME', 1, { body: '2 件目\n改行' });
		await addComment(as(outsider), 'OTHER', 1, { body: '別プロジェクトのコメント' });

		const rows = await db
			.select({ id: issue.id, number: issue.number, projectId: issue.projectId })
			.from(issue);
		for (const r of rows) idOf[`${r.projectId === acmeId ? 'ACME' : 'OTHER'}-${r.number}`] = r.id;

		// 課題に付けた添付と、コメントに付けた添付
		for (const commentId of [null, null]) {
			await db.insert(attachment).values({
				id: uuidv7(),
				projectId: acmeId,
				issueId: idOf['ACME-1'],
				commentId,
				uploaderId: member.id,
				filename: 'a.png',
				contentType: 'image/png',
				size: 1,
				r2Key: uuidv7()
			});
		}
	});

	describe('listExportIssueIds', () => {
		it('ID の一覧は課題一覧と同じ条件・順番', async () => {
			const searches = [
				'',
				'status=all',
				'status=all&sort=due&order=asc',
				'status=all&sort=created&order=asc',
				`assignee=${member.id}&status=all`,
				`reporter=${guest.id}`,
				'due=overdue',
				'q=見積'
			];
			for (const search of searches) {
				const q = new URLSearchParams(search);
				const { issues } = await getIssueListRows(
					as(member),
					'ACME',
					parseListFilters(q, todayJst(), 'page'),
					parseIssueSort(q),
					1
				);
				const { ids, more } = await listExportIssueIds(as(member), 'ACME', search);
				expect(ids.map(numberOf), search).toEqual(issues.map((i) => i.number));
				expect(more).toBe(false);
			}
		});

		it('上限を超えたら止める', async () => {
			// 文言は上限の数から作る（本番は EXPORT_MAX_ISSUES の 10,000）
			const over = new AppError('validation', '3 件を超えています。絞り込んでから出力してください');
			await expect(
				listExportIssueIds(as(member), 'ACME', 'status=all', { max: 3 })
			).rejects.toThrow(over);
			// ページの途中で上限に届いたときも
			await expect(
				listExportIssueIds(as(member), 'ACME', 'status=all', { max: 3, pageSize: 2, offset: 2 })
			).rejects.toThrow(over);
			const all = await listExportIssueIds(as(member), 'ACME', 'status=all', { max: 4 });
			expect(all).toEqual({ ids: expect.any(Array), more: false });
			expect(all.ids).toHaveLength(4);
		});

		it('ID はページに分けて返す', async () => {
			const all = await listExportIssueIds(as(member), 'ACME', 'status=all');
			const first = await listExportIssueIds(as(member), 'ACME', 'status=all', { pageSize: 3 });
			const second = await listExportIssueIds(as(member), 'ACME', 'status=all', {
				pageSize: 3,
				offset: 3
			});
			expect(first.more).toBe(true);
			expect(second.more).toBe(false);
			expect([...first.ids, ...second.ids]).toEqual(all.ids);
		});
	});

	describe('カスタム属性', () => {
		it('課題の customValues と、属性の定義', async () => {
			await createCustomField(as(admin), 'ACME', {
				name: '重要度',
				type: 'select',
				items: [{ name: '高' }, { name: '低' }]
			});
			const [def] = await listCustomFields(as(admin), 'ACME');
			await db
				.update(issue)
				.set({ customValues: { [def.id]: def.items[0].id } })
				.where(eq(issue.id, idOf['ACME-1']));
			const [one, two] = await getExportIssues(as(member), 'ACME', [
				idOf['ACME-1'],
				idOf['ACME-2']
			]);
			const byNumber = Object.fromEntries([one, two].map((i) => [i.number, i]));
			expect(byNumber[1].customValues).toEqual({ [def.id]: def.items[0].id });
			expect(byNumber[2].customValues).toEqual({});
			expect(await getExportCustomFields(as(member), 'ACME')).toEqual([def]);
		});

		it('ゲストは定義を取れない', async () => {
			await expect(getExportCustomFields(as(guest), 'ACME')).rejects.toEqual(
				expect.objectContaining({ code: 'forbidden' })
			);
			await expect(getExportCustomFields(as(outsider), 'ACME')).rejects.toEqual(
				expect.objectContaining({ code: 'not_found' })
			);
		});
	});

	describe('getExportIssues', () => {
		it('課題の項目と名前', async () => {
			const [one] = await getExportIssues(as(member), 'ACME', [idOf['ACME-1']]);
			expect(one).toMatchObject({
				id: idOf['ACME-1'],
				number: 1,
				title: '見積の作成',
				description: '1 行目\n2 行目',
				typeName: 'バグ',
				categories: [{ name: 'カテゴリーA' }, { name: 'カテゴリーB' }],
				status: 'todo',
				statusName: '未着手',
				priority: 'high',
				resolution: null,
				milestoneName: 'v1',
				assignees: [
					{ id: guest.id, name: '顧客 次郎' },
					{ id: member.id, name: '開発 花子' }
				],
				reporterId: member.id,
				reporterName: '開発 花子',
				parentNumber: null,
				startDate: '2026-11-01',
				dueDate: '2099-11-30',
				estimatedHours: 3,
				actualHours: 2.5,
				attachmentCount: 2,
				commentCount: 2
			});
			expect(one.createdAt).toBeInstanceOf(Date);
			expect(one.updatedAt).toBeInstanceOf(Date);
			const [child] = await getExportIssues(as(member), 'ACME', [idOf['ACME-3']]);
			expect(child).toMatchObject({
				statusName: '確認待ち',
				parentNumber: 1,
				typeId: null,
				typeName: null,
				estimatedHours: null,
				actualHours: null,
				attachmentCount: 0,
				commentCount: 0
			});
		});

		it('他のプロジェクトの ID と削除した課題は返さない', async () => {
			const rows = await getExportIssues(as(admin), 'ACME', [
				idOf['OTHER-1'],
				idOf['ACME-5'],
				idOf['ACME-2']
			]);
			expect(rows.map((r) => r.number)).toEqual([2]);
		});

		it('26 個以上の ID は受けない', async () => {
			const ids = Array.from({ length: 26 }, () => uuidv7());
			await expect(getExportIssues(as(member), 'ACME', ids)).rejects.toThrow(
				new AppError('validation', 'ID は 25 個まで指定できます')
			);
			await expect(getExportComments(as(member), 'ACME', ids, 0)).rejects.toThrow(
				new AppError('validation', 'ID は 25 個まで指定できます')
			);
		});
	});

	describe('getExportComments', () => {
		it('コメントは課題ごとに古い順で、offset から', async () => {
			const ids = [idOf['ACME-1'], idOf['OTHER-1'], idOf['ACME-2']];
			const all = await getExportComments(as(member), 'ACME', ids, 0);
			expect(all.map((c) => [c.issueId, c.authorName, c.body])).toEqual([
				[idOf['ACME-1'], '開発 花子', '1 件目'],
				[idOf['ACME-1'], '顧客 次郎', '2 件目\n改行']
			]);
			expect(all[0].createdAt).toBeInstanceOf(Date);
			const rest = await getExportComments(as(member), 'ACME', ids, 1);
			expect(rest.map((c) => c.body)).toEqual(['2 件目\n改行']);
		});

		it('削除した課題のコメントは返さない', async () => {
			await addComment(as(member), 'ACME', 2, { body: '消す前のコメント' });
			await deleteIssue(as(member), 'ACME', 2);
			expect(await getExportComments(as(member), 'ACME', [idOf['ACME-2']], 0)).toEqual([]);
		});
	});

	it('ゲスト・閲覧者は出力できない（設定によらないので、D1 を読む前に断る）', async () => {
		for (const actor of [guest, viewer]) {
			const forbidden = expect.objectContaining({ code: 'forbidden' });
			const before = roundTrips(db);
			await expect(listExportIssueIds(as(actor), 'ACME', '')).rejects.toEqual(forbidden);
			await expect(getExportIssues(as(actor), 'ACME', [idOf['ACME-1']])).rejects.toEqual(forbidden);
			await expect(getExportComments(as(actor), 'ACME', [idOf['ACME-1']], 0)).rejects.toEqual(
				forbidden
			);
			await expect(getExportCustomFields(as(actor), 'ACME')).rejects.toEqual(forbidden);
			expect(roundTrips(db) - before).toBe(0);
		}
	});

	it('管理者が CSV 出力を管理者のみにすると、メンバーは出力できない（理由を画面に出す restricted。管理者はできる）', async () => {
		await updateHeavyOpsPolicy(as(admin), { api: 'guest', export: 'admin', bulkEdit: 'guest' });
		const restricted = expect.objectContaining({
			code: 'restricted',
			message: '管理者がこの操作を使えるロールを限っています'
		});
		const ids = [idOf['ACME-1']];
		await expect(listExportIssueIds(as(member), 'ACME', '')).rejects.toEqual(restricted);
		await expect(getExportIssues(as(member), 'ACME', ids)).rejects.toEqual(restricted);
		await expect(getExportComments(as(member), 'ACME', ids, 0)).rejects.toEqual(restricted);
		await expect(getExportCustomFields(as(member), 'ACME')).rejects.toEqual(restricted);
		expect((await listExportIssueIds(as(admin), 'ACME', 'status=all')).ids.length).toBeGreaterThan(
			0
		);
		expect(await getExportIssues(as(admin), 'ACME', ids)).toHaveLength(1);
	});

	it('参加していないプロジェクトは見つからない', async () => {
		const notFound = expect.objectContaining({ code: 'not_found' });
		await expect(listExportIssueIds(as(outsider), 'ACME', '')).rejects.toEqual(notFound);
		await expect(getExportIssues(as(outsider), 'ACME', [idOf['ACME-1']])).rejects.toEqual(notFound);
		await expect(getExportComments(as(outsider), 'ACME', [idOf['ACME-1']], 0)).rejects.toEqual(
			notFound
		);
	});

	it('どれも D1 への 1 往復', async () => {
		const ids = [idOf['ACME-1'], idOf['ACME-2']];
		for (const run of [
			() => listExportIssueIds(as(member), 'ACME', `assignee=${member.id}&status=all`),
			() => getExportIssues(as(member), 'ACME', ids),
			() => getExportComments(as(member), 'ACME', ids, 0)
		]) {
			const before = roundTrips(db);
			await run();
			expect(roundTrips(db) - before).toBe(1);
		}
	});

	it('ID で引く文は主キーから読む（プロジェクトの全課題を読まない）', async () => {
		/** 実行計画の各行（SQLite の EXPLAIN QUERY PLAN の detail） */
		const planOf = async (q: { toSQL(): { sql: string; params: unknown[] } }) => {
			const { sql: text, params } = q.toSQL();
			const client = (db as unknown as { $client: Client }).$client;
			const r = await client.execute({ sql: `EXPLAIN QUERY PLAN ${text}`, args: params as InArgs });
			return r.rows.map((row) => String(row.detail));
		};
		const ids = [idOf['ACME-1'], idOf['ACME-2']];
		for (const q of [exportIssuesQuery(db, 'ACME', ids), exportCommentsQuery(db, 'ACME', ids, 0)]) {
			const plan = await planOf(q);
			expect(plan).toContain('SEARCH issue USING INDEX sqlite_autoindex_issue_1 (id=?)');
			expect(plan.join('\n')).not.toMatch(/SEARCH issue USING INDEX issue_\w+_idx \(project_id=\?/);
		}
	});

	it('参加していなくても管理者は出力できる', async () => {
		const { ids } = await listExportIssueIds(as(admin), 'ACME', 'status=all');
		expect(ids).toHaveLength(4);
		expect(
			await db.select({ n: issue.number }).from(issue).where(eq(issue.id, ids[0]))
		).toHaveLength(1);
	});
});
