import type { Client, InArgs } from '@libsql/client';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { BULK_EDIT_OVER_LIMIT } from '#lib/issue-bulk-edit.ts';
import type { Actor } from '../authz';
import type { DB } from '../db';
import {
	comment,
	issue as issueTable,
	issueChange,
	milestone,
	notification,
	project as projectTable,
	webhook
} from '../db/schema';
import { AppError } from '../errors';
import {
	createTestBase,
	createTestDb,
	ctxOf,
	roundTrips,
	seedProject,
	seedUser
} from '../test-utils';
import { bulkCreateIssues, bulkEditIssues } from './issue-bulk';
import { listBulkEditNumbers } from './issue-export';
import { updateHeavyOpsPolicy } from './instance-settings';
import {
	createCategory,
	createMilestone,
	listCategories,
	listIssueTypes,
	listMilestones
} from './issue-fields';
import { bulkEditCommentersQuery, bulkEditIssuesQuery } from './issue-input';
import { createIssue, deleteIssue, getIssue } from './issues';

const OP = '0193f1c2-0000-4000-8000-0000000000aa';

describe('bulkEditIssues', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, member: Actor, guest: Actor, viewer: Actor;
	let projectId: string;
	const as = (a: Actor) => ctxOf(base, a);
	const edit = (
		actor: Actor,
		numbers: number[],
		changes: Record<string, unknown>,
		comment?: string,
		opId = OP
	) => bulkEditIssues(as(actor), 'ACME', { opId, numbers, changes, comment });
	const issueOf = async (n: number) => (await getIssue(as(admin), 'ACME', n)).issue;
	const changesOf = async (n: number) => {
		const { id } = await issueOf(n);
		return db.select().from(issueChange).where(eq(issueChange.issueId, id));
	};
	const commentsOf = async (n: number) => {
		const { id } = await issueOf(n);
		return db.select().from(comment).where(eq(comment.issueId, id));
	};
	const flush = async () => {
		while (base.pending.length) await Promise.all(base.pending.splice(0));
	};
	const validation = async (p: Promise<unknown>) => {
		const e = await p.catch((err: unknown) => err);
		expect(e).toBeInstanceOf(AppError);
		expect((e as AppError).code).toBe('validation');
		return e as AppError;
	};

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin', '管理');
		member = await seedUser(db, 'member', '花子');
		guest = await seedUser(db, 'guest', '太郎');
		viewer = await seedUser(db, 'viewer', '見る人');
		projectId = (await seedProject(db, { key: 'ACME', members: [member, guest, viewer] })).id;
		for (const title of ['A', 'B', 'C']) {
			await createIssue(as(admin), 'ACME', { title, assigneeIds: [admin.id, guest.id] });
		}
		await flush();
		base.fetched.length = 0;
	});

	it('項目を変え、「なし」で空にし、担当者とカテゴリーは置き換える', async () => {
		await createCategory(as(admin), 'ACME', { name: 'UI' });
		await createCategory(as(admin), 'ACME', { name: 'API' });
		await createMilestone(as(admin), 'ACME', { name: 'v1' });
		const [ui, api] = await listCategories(as(admin), 'ACME');
		const [v1] = await listMilestones(as(admin), 'ACME');
		const [type] = await listIssueTypes(as(admin), 'ACME');
		await db
			.update(issueTable)
			.set({ categoryIds: [ui.id], milestoneId: v1.id, dueDate: '2026-12-01' });
		const res = await edit(admin, [1, 2, 3], {
			typeId: type.id,
			status: 'done',
			resolution: 'fixed',
			priority: 'high',
			assigneeIds: [member.id],
			categoryIds: [api.id],
			milestoneId: '',
			dueDate: ''
		});
		expect(res).toEqual({ done: [1, 2, 3], skipped: [] });
		for (const n of [1, 2, 3]) {
			expect(await issueOf(n)).toMatchObject({
				typeId: type.id,
				status: 'done',
				resolution: 'fixed',
				priority: 'high',
				assigneeIds: [member.id],
				categoryIds: [api.id],
				milestoneId: null,
				dueDate: null
			});
			expect(await changesOf(n)).toHaveLength(1);
		}
	});

	it('削除済み・見つからない番号は飛ばして残りを書く', async () => {
		await deleteIssue(as(admin), 'ACME', 2);
		const res = await edit(admin, [1, 2, 99, 3], { priority: 'high' });
		expect(res).toEqual({
			done: [1, 3],
			skipped: [
				{ number: 2, message: '削除されています' },
				{ number: 99, message: '課題が見つかりません' }
			]
		});
		expect((await issueOf(1)).priority).toBe('high');
		expect((await issueOf(2)).priority).not.toBe('high');
	});

	it('課題ごとの日付のエラーは飛ばす', async () => {
		await db
			.update(issueTable)
			.set({ startDate: '2026-12-10' })
			.where(and(eq(issueTable.projectId, projectId), eq(issueTable.number, 2)));
		const res = await edit(admin, [1, 2], { dueDate: '2026-12-01' });
		expect(res).toEqual({
			done: [1],
			skipped: [{ number: 2, message: '開始日は期限日以前の日付にしてください' }]
		});
		expect((await issueOf(1)).dueDate).toBe('2026-12-01');
		expect((await issueOf(2)).dueDate).toBeNull();
	});

	it('全件で同じになるエラーは何も書かない', async () => {
		const outsider = await seedUser(db, 'member', '外の人');
		await createMilestone(as(admin), 'ACME', { name: 'old' });
		const [old] = await listMilestones(as(admin), 'ACME');
		await db.update(milestone).set({ completedAt: new Date() }).where(eq(milestone.id, old.id));
		await validation(edit(admin, [1, 2], { assigneeIds: [outsider.id] }));
		await validation(edit(admin, [1, 2], { milestoneId: old.id }));
		await validation(edit(admin, [1, 2], { typeId: 'no-such-type' }));
		await validation(edit(admin, [1, 2], { title: '変える' }));
		await validation(edit(admin, [1, 2], { startDate: '2026-12-10', dueDate: '2026-12-01' }));
		for (const n of [1, 2]) expect(await changesOf(n)).toHaveLength(0);
	});

	it('ゲストはできる・閲覧者とアーカイブは拒む', async () => {
		expect(await edit(guest, [1], { status: 'in_progress', assigneeIds: [] })).toEqual({
			done: [1],
			skipped: []
		});
		expect(await issueOf(1)).toMatchObject({ status: 'in_progress', assigneeIds: [] });
		// 閲覧者は設定によらず使えないので、D1 を読む前に断る
		const before = roundTrips(db);
		const denied = await edit(viewer, [2], { status: 'done' }).catch((e: unknown) => e);
		expect(denied).toBeInstanceOf(AppError);
		expect((denied as AppError).code).toBe('forbidden');
		expect(roundTrips(db) - before).toBe(0);
		await expect(edit(viewer, [2], {}, 'コメント')).rejects.toBeInstanceOf(AppError);
		await db.update(projectTable).set({ archivedAt: new Date() });
		await expect(edit(admin, [2], { status: 'done' })).rejects.toBeInstanceOf(AppError);
		expect((await issueOf(2)).status).toBe('todo');
		expect(await commentsOf(2)).toHaveLength(0);
	});

	it('管理者がまとめて操作をメンバー以上にすると、ゲストはできず課題も変わらない', async () => {
		await updateHeavyOpsPolicy(as(admin), { api: 'guest', export: 'member', bulkEdit: 'member' });
		const restricted = {
			code: 'restricted',
			message: '管理者がこの操作を使えるロールを限っています'
		};
		await expect(edit(guest, [1], { status: 'done' })).rejects.toMatchObject(restricted);
		await expect(edit(guest, [1], {}, 'コメント')).rejects.toMatchObject(restricted);
		await expect(listBulkEditNumbers(as(guest), 'ACME', '')).rejects.toMatchObject(restricted);
		expect((await issueOf(1)).status).toBe('todo');
		expect(await commentsOf(1)).toHaveLength(0);
		expect(await edit(member, [1], { status: 'done' })).toEqual({ done: [1], skipped: [] });
	});

	it('コメントだけでも付き、更新日時が進み、通知と Webhook が出る', async () => {
		await db.insert(webhook).values({
			id: 'wh',
			projectId,
			name: '受け口',
			url: 'https://hooks.example.com/a',
			secret: 's',
			events: ['commented'],
			createdBy: admin.id
		});
		const before = (await issueOf(1)).updatedAt;
		await new Promise((r) => setTimeout(r, 5));
		const res = await edit(member, [1, 2], {}, '  リリース済み  ');
		expect(res).toEqual({ done: [1, 2], skipped: [] });
		const [c] = await commentsOf(1);
		expect(c).toMatchObject({ authorId: member.id, body: 'リリース済み' });
		expect((await issueOf(1)).updatedAt.getTime()).toBeGreaterThan(before.getTime());
		expect(await changesOf(1)).toHaveLength(0);
		const notes = await db.select().from(notification).where(eq(notification.userId, admin.id));
		expect(notes).toEqual([expect.objectContaining({ type: 'bulk_updated', count: 2 })]);
		await flush();
		const hooks = base.fetched.filter((f) => f.url === 'https://hooks.example.com/a');
		expect(hooks).toHaveLength(1);
		expect(hooks[0].body).toMatchObject({
			event: 'issues_bulk_updated',
			comment: { body: 'リリース済み' }
		});
	});

	it('すでに同じ値の課題は書かずに done に入れる', async () => {
		await edit(admin, [1], { priority: 'high' });
		const res = await edit(admin, [1, 2], { priority: 'high' }, undefined, `${OP.slice(0, -2)}bb`);
		expect(res).toEqual({ done: [1, 2], skipped: [] });
		expect(await changesOf(1)).toHaveLength(1);
		expect(await changesOf(2)).toHaveLength(1);
	});

	it('同じ opId で送り直してもコメントと変更履歴は増えない', async () => {
		await edit(admin, [1, 2], { status: 'done' }, 'まとめて完了');
		await edit(admin, [1, 2], { status: 'done' }, 'まとめて完了');
		for (const n of [1, 2]) {
			expect(await commentsOf(n)).toHaveLength(1);
			expect(await changesOf(n)).toHaveLength(1);
		}
		// guest は担当者なので、2 回目でもまとめ通知は 1 行で件数は 2 のまま（起票の担当の通知は除く）
		const notes = await db.select().from(notification).where(eq(notification.userId, guest.id));
		expect(notes.filter((n) => n.type.startsWith('bulk_'))).toEqual([
			expect.objectContaining({ type: 'bulk_updated', count: 2 })
		]);
	});

	it('何も指定がなければ validation', async () => {
		const e = await validation(edit(admin, [1], {}, '   '));
		expect(e.message).toBe('変える項目かコメントを入力してください');
	});

	it('26 件以上・重複した番号・opId が UUID でないときは validation', async () => {
		const many = Array.from({ length: 26 }, (_, i) => i + 1);
		await validation(edit(admin, many, { priority: 'high' }));
		await validation(edit(admin, [1, 1], { priority: 'high' }));
		await validation(edit(admin, [1], { priority: 'high' }, undefined, 'op'));
	});

	it('ステータスを変えた課題は、その列の末尾に番号の順で並ぶ', async () => {
		await createIssue(as(admin), 'ACME', { title: 'D', status: 'in_progress' });
		await edit(admin, [3, 1], { status: 'in_progress' });
		const rows = await db
			.select({ number: issueTable.number, position: issueTable.position })
			.from(issueTable)
			.where(eq(issueTable.status, 'in_progress'));
		const order = rows.sort((a, b) => (a.position < b.position ? -1 : 1)).map((r) => r.number);
		expect(order).toEqual([4, 1, 3]);
	});

	it('番号で引く文は (project_id, number) の索引で引く（プロジェクトの全課題を読まない）', async () => {
		/** 実行計画の各行（SQLite の EXPLAIN QUERY PLAN の detail） */
		const planOf = async (q: { toSQL(): { sql: string; params: unknown[] } }) => {
			const { sql: text, params } = q.toSQL();
			const client = (db as unknown as { $client: Client }).$client;
			const r = await client.execute({ sql: `EXPLAIN QUERY PLAN ${text}`, args: params as InArgs });
			return r.rows.map((row) => String(row.detail)).join('\n');
		};
		for (const q of [
			bulkEditIssuesQuery(db, 'ACME', [1, 2]),
			bulkEditCommentersQuery(db, 'ACME', [1, 2])
		]) {
			const plan = await planOf(q);
			expect(plan).toMatch(
				/SEARCH issue USING (COVERING )?INDEX \w+ \(project_id=\? AND number=\?\)/
			);
			expect(plan).not.toMatch(/SCAN (issue|comment)\b/);
		}
	});

	it('D1 の往復は 1 回の呼び出しで 4 回まで（読み取り・書き込み・通知・メール先）', async () => {
		// 項目の変更・コメント・通知（担当の guest と起票者でない member にメール）・ステータスの位置をすべて含む
		await createIssue(as(guest), 'ACME', { title: 'D' });
		await flush();
		const before = roundTrips(db);
		await edit(member, [1, 2, 3, 4], { status: 'done', assigneeIds: [guest.id] }, '確認しました');
		expect(roundTrips(db) - before).toBeLessThanOrEqual(4);
		// 2 回目（同じ操作）はメール先を読まない
		const second = roundTrips(db);
		await createIssue(as(guest), 'ACME', { title: 'E' });
		const afterCreate = roundTrips(db);
		await edit(member, [5], { status: 'done', assigneeIds: [guest.id] }, '確認しました');
		expect(roundTrips(db) - afterCreate).toBeLessThanOrEqual(3);
		expect(afterCreate).toBeGreaterThan(second);
	});
});

describe('listBulkEditNumbers', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, guest: Actor, viewer: Actor;
	const as = (a: Actor) => ctxOf(base, a);

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin');
		guest = await seedUser(db, 'guest');
		viewer = await seedUser(db, 'viewer');
		await seedProject(db, { key: 'ACME', members: [guest, viewer] });
	});

	it('課題一覧と同じ条件・並びの番号', async () => {
		await createIssue(as(admin), 'ACME', { title: 'a', dueDate: '2026-12-03' });
		await createIssue(as(admin), 'ACME', { title: 'b', dueDate: '2026-12-01', status: 'done' });
		await createIssue(as(admin), 'ACME', { title: 'c', dueDate: '2026-12-02' });
		expect(await listBulkEditNumbers(as(guest), 'ACME', '?status=all&sort=due&order=asc')).toEqual({
			numbers: [2, 3, 1]
		});
		// 既定（完了以外・キーの降順）
		expect(await listBulkEditNumbers(as(guest), 'ACME', '')).toEqual({ numbers: [3, 1] });
	});

	it('500 件を超えたら validation', async () => {
		const items = Array.from({ length: 100 }, (_, i) => ({ title: `t${i}` }));
		for (let i = 0; i < 5; i++)
			await bulkCreateIssues(as(admin), 'ACME', { items }, { dryRun: false });
		expect((await listBulkEditNumbers(as(admin), 'ACME', '?status=all')).numbers).toHaveLength(500);
		await createIssue(as(admin), 'ACME', { title: '501' });
		const e = await listBulkEditNumbers(as(admin), 'ACME', '?status=all').catch((x: unknown) => x);
		expect(e).toBeInstanceOf(AppError);
		expect((e as AppError).message).toBe(BULK_EDIT_OVER_LIMIT);
	});

	it('閲覧者は拒む', async () => {
		await expect(listBulkEditNumbers(as(viewer), 'ACME', '')).rejects.toBeInstanceOf(AppError);
	});
});
