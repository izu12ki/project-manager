import { eq, lt, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { UUID } from 'uuidv7';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { issue, notification, projectMember, user, userUnread } from '../db/schema';
import { createIssue } from '../services/issues';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import { notify, notifyBulk, type BulkNotifyInput, type NotifyInput } from '.';
import { pruneBulkNotifications, pruneIssueNotifications, uuidv7Floor } from './retention';

const DAY = 86_400_000;

describe('通知の保持期間', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, member: Actor, guest: Actor;
	let project: NotifyInput['project'];
	let target: NotifyInput['issue'];
	const as = (a: Actor) => ctxOf(base, a);
	const assign = (): NotifyInput['events'] => [
		{ kind: 'assignees_added', assigneeIds: [member.id] }
	];
	const ids = async () =>
		(await db.select({ id: notification.id }).from(notification)).map((r) => r.id);
	/** いまから ago ミリ秒前に作られた課題ごとの通知を直接入れ、その ID を返す */
	const insertOld = async (ago: number, extra: Partial<typeof notification.$inferInsert> = {}) => {
		const ms = Date.now() - ago;
		const id = UUID.fromFieldsV7(ms, 0, 0, 0).toString();
		await db.insert(notification).values({
			id,
			userId: member.id,
			actorId: admin.id,
			issueId: target.id,
			type: 'assigned',
			createdAt: new Date(ms),
			...extra
		});
		return id;
	};
	const insertOldBulk = (id: string, ago: number, projectId = project.id) =>
		db.insert(notification).values({
			id,
			userId: member.id,
			actorId: admin.id,
			projectId,
			type: 'bulk_assigned',
			count: 1,
			createdAt: new Date(Date.now() - ago)
		});
	const run = (events = assign()) => notify(as(admin), { project, issue: target, events });

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin', '管理');
		member = await seedUser(db, 'member', '花子');
		guest = await seedUser(db, 'guest', '太郎');
		const p = await seedProject(db, { key: 'ACME', members: [member, guest] });
		project = { id: p.id, key: 'ACME', name: 'Acme' };
		await createIssue(as(guest), 'ACME', { title: 'A' });
		await Promise.all(base.pending);
		const [i] = await db.select().from(issue);
		target = { id: i.id, number: i.number, title: i.title };
		await db.delete(notification);
	});

	it('uuidv7Floor はその時刻の uuidv7 より小さくなく、1ms 前の uuidv7 より大きい', () => {
		const t = Date.now();
		const prev = UUID.fromFieldsV7(t - 1, 4095, 0x3fffffff, 0xffffffff).toString();
		const same = UUID.fromFieldsV7(t, 0, 0, 0).toString();
		expect(prev < uuidv7Floor(t)).toBe(true);
		expect(uuidv7Floor(t) <= same).toBe(true);
	});

	it('通知を作ると、30 日より前の通知（既読・未読）を消し、それより新しい通知は残す', async () => {
		const readOld = await insertOld(31 * DAY, { readAt: new Date() });
		const unreadOld = await insertOld(31 * DAY + 1000);
		const recent = await insertOld(29 * DAY);
		await run();
		const left = await ids();
		expect(left).not.toContain(readOld);
		expect(left).not.toContain(unreadOld);
		expect(left).toContain(recent);
		expect(left).toHaveLength(2);
	});

	it('未読の通知を消すと未読数が減る', async () => {
		await insertOld(31 * DAY);
		await insertOld(31 * DAY + 1000);
		await insertOld(31 * DAY + 2000, { readAt: new Date() });
		const unread = async () =>
			(await db.select().from(userUnread).where(eq(userUnread.userId, member.id)))[0]
				?.notifications ?? 0;
		expect(await unread()).toBe(2);
		await run();
		// 古い未読 2 件が消え、新しい未読 1 件が増える
		expect(await unread()).toBe(1);
	});

	it('古い通知が 5 件より多くても、1 回に消すのは 5 件', async () => {
		for (let i = 0; i < 7; i++) await insertOld(31 * DAY + i * 1000);
		await run();
		// 古い 2 件 + 新しい 1 件
		expect(await ids()).toHaveLength(3);
	});

	it('まとめ通知は ID が小さくても課題ごとの通知では消さない', async () => {
		const id = '00000000-0000-8000-8000-000000000000';
		await insertOldBulk(id, DAY);
		await run();
		expect(await ids()).toContain(id);
	});

	it('まとめ通知を作ると、30 日より前のまとめ通知を消す', async () => {
		await insertOldBulk('bulk-old', 31 * DAY);
		await notifyBulk(as(admin), { project, items: [{ issue: target, events: assign() }] });
		const left = await ids();
		expect(left).not.toContain('bulk-old');
		expect(left).toHaveLength(1);
	});

	it('opId のまとめ通知で古いまとめ通知を消しても、初回の外部通知は送る', async () => {
		await insertOldBulk('bulk-old', 31 * DAY);
		await notifyBulk(as(admin), {
			project,
			opId: '0193f1c2-0000-4000-8000-000000000001',
			items: [{ issue: target, events: assign() }]
		});
		await Promise.all(base.pending);
		const left = await ids();
		expect(left).not.toContain('bulk-old');
		expect(left).toHaveLength(1);
		expect(base.sent.filter((m) => m.to === member.email)).toHaveLength(1);
	});

	it('受け取る人が 5 人より多いと、その数まで古い通知を消す', async () => {
		const users: Actor[] = [];
		for (let i = 0; i < 7; i++) users.push(await seedUser(db, 'member', `u${i}`));
		const old: string[] = [];
		for (let i = 0; i < 9; i++) old.push(await insertOld(31 * DAY + i * 1000));
		await notify(
			as(admin),
			{
				project,
				issue: target,
				events: [{ kind: 'assignees_added', assigneeIds: users.map((u) => u.id) }]
			},
			{
				participants: { reporterId: guest.id, assigneeIds: [], commenterIds: [] },
				names: new Map(users.map((u) => [u.id, u.name])),
				priority: 'medium'
			}
		);
		const left = await ids();
		// 新しい 7 件を作り、古い 9 件のうち 7 件（作った数）を消す
		expect(left.filter((id) => old.includes(id))).toHaveLength(2);
		expect(left).toHaveLength(9);
	});

	it('課題ごとの通知を作ると、古いまとめ通知（uuidv7 の ID）も消す', async () => {
		const ms = Date.now() - 31 * DAY;
		const id = UUID.fromFieldsV7(ms, 0, 0, 0).toString();
		await db.insert(notification).values({
			id,
			userId: member.id,
			actorId: admin.id,
			projectId: project.id,
			type: 'bulk_assigned',
			count: 1,
			createdAt: new Date(ms)
		});
		await run();
		expect(await ids()).not.toContain(id);
	});

	it('課題ごとの通知を作ると、そのプロジェクトの古いまとめ通知（画面のまとめて操作の ID）も消す', async () => {
		// まとめて操作をしなくなったプロジェクトに、最後の保持期間分のまとめ通知が残らない
		await insertOldBulk('f-old', 31 * DAY);
		await insertOldBulk('f-young', 29 * DAY);
		await run();
		const left = await ids();
		expect(left).not.toContain('f-old');
		expect(left).toContain('f-young');
	});

	it('課題ごとの通知では、古いまとめ通知を 1 回に 5 件まで消す', async () => {
		for (let i = 0; i < 7; i++) await insertOldBulk(`f-old-${i}`, 31 * DAY + i * 1000);
		await run();
		expect((await ids()).filter((id) => id.startsWith('f-old-'))).toHaveLength(2);
	});

	it('課題ごとの通知を作っても、ほかのプロジェクトの古いまとめ通知は消さない', async () => {
		const other = await seedProject(db, { key: 'OTHER', members: [member] });
		await insertOldBulk('f-other', 31 * DAY, other.id);
		await run();
		expect(await ids()).toContain('f-other');
	});

	it('まとめ通知を作っても、ほかのプロジェクトの古いまとめ通知は消さない', async () => {
		const other = await seedProject(db, { key: 'OTHER', members: [member] });
		await insertOldBulk('bulk-other', 31 * DAY, other.id);
		await insertOldBulk('bulk-old', 31 * DAY);
		await notifyBulk(as(admin), { project, items: [{ issue: target, events: assign() }] });
		await notifyBulk(as(admin), {
			project,
			opId: '0193f1c2-0000-4000-8000-000000000003',
			items: [{ issue: target, events: assign() }]
		});
		const left = await ids();
		expect(left).toContain('bulk-other');
		expect(left).not.toContain('bulk-old');
	});

	it('opId のまとめ通知の ID はどの uuidv7 より大きく、課題ごとの通知の削除が読む範囲に入らない', async () => {
		// この人とこの opId の SHA-256 由来の ID は 00 で始まる（そのままなら今の uuidv7 より小さい）
		const fixed = {
			id: '00000000-0000-7000-8000-0000000000b1',
			name: '固定',
			role: 'member' as const
		};
		await db.insert(user).values({ ...fixed, email: 'fixed@example.com', emailVerified: true });
		await db.insert(projectMember).values({ projectId: project.id, userId: fixed.id });
		const op = {
			project,
			opId: '0193f1c2-0000-4000-8000-000000000015',
			items: [
				{ issue: target, events: [{ kind: 'assignees_added', assigneeIds: [fixed.id] }] }
			] satisfies BulkNotifyInput['items']
		};
		await notifyBulk(as(admin), op);
		const [id] = await ids();
		// 同じ操作・同じ人なら同じ ID（送り直しで同じ行に足す）
		await notifyBulk(as(admin), op);
		expect(await ids()).toEqual([id]);
		// 遠い先の時刻の uuidv7 よりも大きい
		expect(id > uuidv7Floor(Date.now() + 1000 * 365 * DAY)).toBe(true);
		// 課題ごとの通知の削除は id < floor の範囲を読む。その範囲にない
		const inRange = await db
			.select({ id: notification.id })
			.from(notification)
			.where(lt(notification.id, uuidv7Floor(Date.now())));
		expect(inRange).toEqual([]);
	});

	it('29 日前のまとめ通知は、まとめ通知を作っても消さない', async () => {
		await insertOldBulk('bulk-young', 29 * DAY);
		await notifyBulk(as(admin), { project, items: [{ issue: target, events: assign() }] });
		expect(await ids()).toContain('bulk-young');
	});

	it('NOTIFICATION_RETENTION_DAYS が 0 なら、まとめ通知（opId なし・あり）でも消さない', async () => {
		base = createTestBase(db, { notificationRetentionDays: 0 });
		await insertOldBulk('bulk-old', 31 * DAY);
		await notifyBulk(as(admin), { project, items: [{ issue: target, events: assign() }] });
		await notifyBulk(as(admin), {
			project,
			opId: '0193f1c2-0000-4000-8000-000000000002',
			items: [{ issue: target, events: assign() }]
		});
		expect(await ids()).toContain('bulk-old');
	});

	it('NOTIFICATION_RETENTION_DAYS が 0 なら消さない', async () => {
		base = createTestBase(db, { notificationRetentionDays: 0 });
		const old = await insertOld(31 * DAY);
		await insertOldBulk('f-old', 31 * DAY);
		await run();
		expect(await ids()).toContain(old);
		expect(await ids()).toContain('f-old');
	});

	it('通知を作らないときは消さない', async () => {
		const old = await insertOld(31 * DAY);
		await run([{ kind: 'assignees_added', assigneeIds: [] }]);
		expect(await ids()).toEqual([old]);
	});

	describe('実行計画', () => {
		const plan = async (item: unknown) => {
			const { sql: text, params } = (
				item as { toSQL(): { sql: string; params: unknown[] } }
			).toSQL();
			// 変数を値に置き換えて EXPLAIN にかける（`?` は比較の値の位置に現れる）
			let i = 0;
			const inlined = text.replace(/\?/g, () => {
				const v = params[i++];
				return typeof v === 'string' ? `'${v}'` : String(v);
			});
			const rows = await db.all<{ detail: string }>(sql.raw(`EXPLAIN QUERY PLAN ${inlined}`));
			return rows.map((r) => r.detail);
		};

		it('課題ごとの通知の削除は主キーの索引を ID の範囲で引く', async () => {
			const details = await plan(pruneIssueNotifications(db, 30, 1));
			expect(details.join('\n')).toContain('sqlite_autoindex_notification_1 (id<?)');
		});

		it('まとめ通知の削除は、そのプロジェクトの古い行だけを部分索引の範囲で引く', async () => {
			const details = await plan(pruneBulkNotifications(db, project.id, 30, 1));
			expect(details.join('\n')).toContain(
				'SEARCH notification USING INDEX notification_project_idx (project_id=? AND created_at<?)'
			);
			expect(details.some((d) => d.includes('SCAN notification'))).toBe(false);
			// order by created_at は索引の順で済む（並べ替えの一時表を作らない）
			expect(details.some((d) => d.includes('TEMP B-TREE'))).toBe(false);
		});
	});
});
