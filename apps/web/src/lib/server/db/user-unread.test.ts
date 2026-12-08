// user_unread（サイドバーの未読数）を notification・watch などのトリガーが保つことを確かめる。
// notification・watch・project_member・user・issue・project の表を作り直すマイグレーションでトリガーが消えると、ここが失敗する
import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { mentionToken } from '#lib/mentions.ts';
import type { Actor } from '../authz';
import { addComment, deleteComment } from '../services/comments';
import { bulkCreateIssues } from '../services/issue-bulk';
import { createIssue, deleteIssue, updateIssue } from '../services/issues';
import { markAllRead, markIssueRead, markRead } from '../services/notifications';
import { removeMember, setProjectArchived } from '../services/projects';
import { changeUserRole } from '../services/users';
import { unwatchIssue, watchIssue } from '../services/watches';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import type { DB } from '.';
import { issue, notification, project, projectMember, user, userUnread, watch } from './schema';

describe('user_unread', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, a: Actor, b: Actor, g: Actor;
	const as = (actor: Actor) => ctxOf(base, actor);

	/** 見える未読の数（通知の一覧・ウォッチ中の一覧と同じ条件で数える）と、トリガーが保つ数。ユーザー名 → [通知, ウォッチ] */
	async function counts() {
		const real = await db.all<{ name: string; n: number; w: number }>(sql`
			select u.name as name,
				(select count(*) from notification n where n.user_id = u.id and n.read_at is null
					and (u.role = 'admin' or exists (select 1 from project_member m where m.user_id = u.id
						and m.project_id in (n.project_id, (select project_id from issue where id = n.issue_id))))) as n,
				(select count(*) from watch w join issue i on i.id = w.issue_id join project p on p.id = i.project_id
					where w.user_id = u.id and w.unread = 1 and i.deleted_at is null and p.archived_at is null
					and (u.role = 'admin' or exists (select 1 from project_member m
						where m.user_id = u.id and m.project_id = i.project_id))) as w
			from user u`);
		const kept = await db
			.select({ name: user.name, n: userUnread.notifications, w: userUnread.watching })
			.from(userUnread)
			.innerJoin(user, eq(user.id, userUnread.userId));
		const fmt = (rows: { name: string; n: number; w: number }[]) =>
			Object.fromEntries(
				rows
					.filter((r) => r.n !== 0 || r.w !== 0)
					.map((r) => [r.name, [r.n, r.w]])
					.sort(([x], [y]) => String(x).localeCompare(String(y)))
			);
		return { real: fmt(real), kept: fmt(kept) };
	}
	/** expected は 0 でない人だけ（名前 → [通知, ウォッチ]） */
	async function expectConsistent(expected: Record<string, [number, number]>) {
		const { real, kept } = await counts();
		expect(real).toEqual(expected);
		expect(kept).toEqual(real);
	}
	const idOf = async (key: string, number: number) => {
		const [row] = await db
			.select({ id: issue.id })
			.from(issue)
			.innerJoin(project, eq(project.id, issue.projectId))
			.where(and(eq(project.key, key), eq(issue.number, number)));
		return row.id;
	};
	const watchRow = async (u: Actor, key: string, number: number) => {
		const [row] = await db
			.select({ unread: watch.unread })
			.from(watch)
			.where(and(eq(watch.userId, u.id), eq(watch.issueId, await idOf(key, number))));
		return row;
	};

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin', 'admin');
		a = await seedUser(db, 'member', 'a');
		b = await seedUser(db, 'member', 'b');
		g = await seedUser(db, 'guest', 'g');
		await seedProject(db, { key: 'ACME', members: [a, b, g] });
		await seedProject(db, { key: 'BETA', name: 'Beta', members: [a, b] });
	});

	it('通知の作成・既読・すべて既読・課題を開いて既読で数が変わる', async () => {
		await createIssue(as(b), 'ACME', { title: 'x', assigneeIds: [a.id] });
		await addComment(as(b), 'ACME', 1, { body: 'c1' });
		await expectConsistent({ a: [2, 0] });

		const [first] = await db.select().from(notification).where(eq(notification.userId, a.id));
		await markRead(as(a), first.id);
		await expectConsistent({ a: [1, 0] });
		// 既読のものをもう一度既読にしても変わらない
		await markRead(as(a), first.id);
		await expectConsistent({ a: [1, 0] });

		await markIssueRead(as(a), 'ACME', 1);
		await expectConsistent({});

		await addComment(as(b), 'ACME', 1, { body: 'c2' });
		await addComment(as(b), 'ACME', 1, { body: 'c3' });
		await expectConsistent({ a: [2, 0] });
		await markAllRead(as(a));
		await expectConsistent({});
	});

	it('コメントを消すと、そのコメントの未読の通知の分だけ減る', async () => {
		await createIssue(as(b), 'ACME', { title: 'x' });
		const { id } = await addComment(as(b), 'ACME', 1, { body: `${mentionToken(a)} 見て` });
		await expectConsistent({ a: [1, 0] });
		await deleteComment(as(b), 'ACME', 1, id);
		await expectConsistent({});
	});

	it('ウォッチの未読: ほかの人の更新で増え、自分の更新・課題を開く・ウォッチを外すで減る', async () => {
		await createIssue(as(b), 'ACME', { title: 'x' });
		await watchIssue(as(a), 'ACME', 1);
		await expectConsistent({});

		await updateIssue(as(b), 'ACME', 1, { title: 'x2' });
		await expectConsistent({ a: [0, 1] });
		await updateIssue(as(a), 'ACME', 1, { title: 'x3' });
		await expectConsistent({});

		await updateIssue(as(b), 'ACME', 1, { title: 'x4' });
		await markIssueRead(as(a), 'ACME', 1);
		await expectConsistent({});

		await updateIssue(as(b), 'ACME', 1, { title: 'x5' });
		await expectConsistent({ a: [0, 1] });
		await unwatchIssue(as(a), 'ACME', 1);
		await expectConsistent({});
	});

	it('プロジェクトから外すと、その人のそのプロジェクトの未読の通知（課題の通知とまとめ通知）は既読になり、ウォッチは外れる', async () => {
		await createIssue(as(b), 'ACME', { title: 'x', assigneeIds: [a.id] });
		await createIssue(as(b), 'BETA', { title: 'y', assigneeIds: [a.id] });
		await bulkCreateIssues(
			as(admin),
			'ACME',
			{
				items: [
					{ title: 'p', assigneeIds: [a.id] },
					{ title: 'q', assigneeIds: [a.id] }
				]
			},
			{ dryRun: false }
		);
		await watchIssue(as(a), 'ACME', 1);
		await watchIssue(as(a), 'BETA', 1);
		await updateIssue(as(b), 'ACME', 1, { title: 'x2' });
		await updateIssue(as(b), 'BETA', 1, { title: 'y2' });
		await expectConsistent({ a: [3, 2] });

		await removeMember(as(admin), 'ACME', a.id);
		await expectConsistent({ a: [1, 1] });
		expect(await watchRow(a, 'ACME', 1)).toBeUndefined();
		expect(await watchRow(a, 'BETA', 1)).toEqual({ unread: true });
		// 外した人の未読の通知は、表の上でも既読になっている（数えないだけではない）
		const unreadRows = await db
			.select({ id: notification.id })
			.from(notification)
			.where(and(eq(notification.userId, a.id), sql`${notification.readAt} is null`));
		expect(unreadRows).toHaveLength(1);
	});

	it('管理者からメンバーに変えると、参加していないプロジェクトの未読は既読になり、そのウォッチは外れる', async () => {
		// メンバーから管理者に上げた人（BETA の参加の行が残っている）
		const x = await seedUser(db, 'admin', 'x');
		await db.insert(projectMember).values({ projectId: await projectId('BETA'), userId: x.id });
		await createIssue(as(b), 'ACME', { title: 'x', assigneeIds: [x.id] });
		await createIssue(as(b), 'BETA', { title: 'y', assigneeIds: [x.id] });
		await bulkCreateIssues(
			as(admin),
			'ACME',
			{ items: [{ title: 'p', assigneeIds: [x.id] }] },
			{ dryRun: false }
		);
		await watchIssue(as(x), 'ACME', 1);
		await watchIssue(as(x), 'BETA', 1);
		await updateIssue(as(b), 'ACME', 1, { title: 'x2' });
		await updateIssue(as(b), 'BETA', 1, { title: 'y2' });
		await expectConsistent({ x: [3, 2] });

		await changeUserRole(as(admin), x.id, 'member');
		await expectConsistent({ x: [1, 1] });
		expect(await watchRow(x, 'ACME', 1)).toBeUndefined();
		expect(await watchRow(x, 'BETA', 1)).toEqual({ unread: true });
	});

	it('メンバー・ゲスト・閲覧者の間のロール変更では未読は変わらない', async () => {
		await createIssue(as(b), 'ACME', { title: 'x', assigneeIds: [g.id] });
		await watchIssue(as(g), 'ACME', 1);
		await updateIssue(as(b), 'ACME', 1, { title: 'x2' });
		await expectConsistent({ g: [1, 1] });
		await changeUserRole(as(admin), g.id, 'member');
		await expectConsistent({ g: [1, 1] });
		await changeUserRole(as(admin), g.id, 'viewer');
		await expectConsistent({ g: [1, 1] });
		// 閲覧者から管理者に上げて戻しても、参加しているプロジェクトの分は残る
		await changeUserRole(as(admin), g.id, 'admin');
		await changeUserRole(as(admin), g.id, 'guest');
		await expectConsistent({ g: [1, 1] });
	});

	it('古い参加の行を持つ管理者の参加の行を消しても、未読は変わらない', async () => {
		const x = await seedUser(db, 'admin', 'x');
		await db.insert(projectMember).values({ projectId: await projectId('ACME'), userId: x.id });
		await createIssue(as(b), 'ACME', { title: 'x', assigneeIds: [x.id] });
		await watchIssue(as(x), 'ACME', 1);
		await updateIssue(as(b), 'ACME', 1, { title: 'x2' });
		await expectConsistent({ x: [1, 1] });
		await removeMember(as(admin), 'ACME', x.id);
		await expectConsistent({ x: [1, 1] });
	});

	it('課題を削除すると、そのウォッチの未読は既読になり、通知の未読は残る', async () => {
		await createIssue(as(b), 'ACME', { title: 'x', assigneeIds: [a.id] });
		await watchIssue(as(a), 'ACME', 1);
		await watchIssue(as(g), 'ACME', 1);
		await updateIssue(as(b), 'ACME', 1, { title: 'x2' });
		await expectConsistent({ a: [1, 1], g: [0, 1] });
		await deleteIssue(as(b), 'ACME', 1);
		await expectConsistent({ a: [1, 0] });
		expect(await watchRow(a, 'ACME', 1)).toEqual({ unread: false });
		expect(await watchRow(g, 'ACME', 1)).toEqual({ unread: false });
	});

	it('プロジェクトをアーカイブすると、そのプロジェクトのウォッチの未読は既読になり、通知の未読は残る。アーカイブを戻しても未読に戻らない', async () => {
		await createIssue(as(b), 'ACME', { title: 'x', assigneeIds: [a.id] });
		await createIssue(as(b), 'BETA', { title: 'y' });
		await watchIssue(as(a), 'ACME', 1);
		await watchIssue(as(a), 'BETA', 1);
		await updateIssue(as(b), 'ACME', 1, { title: 'x2' });
		await updateIssue(as(b), 'BETA', 1, { title: 'y2' });
		await expectConsistent({ a: [1, 2] });
		await setProjectArchived(as(admin), 'ACME', true);
		await expectConsistent({ a: [1, 1] });
		await setProjectArchived(as(admin), 'ACME', false);
		await expectConsistent({ a: [1, 1] });
		expect(await watchRow(a, 'ACME', 1)).toEqual({ unread: false });
	});

	it('アーカイブしたプロジェクトから担当者を外しても、ほかの人のウォッチは未読にならない', async () => {
		await createIssue(as(b), 'ACME', { title: 'x', assigneeIds: [b.id] });
		await watchIssue(as(a), 'ACME', 1);
		await setProjectArchived(as(admin), 'ACME', true);
		// 外すと担当者の列が書き換わる（課題の UPDATE）
		await removeMember(as(admin), 'ACME', b.id);
		await expectConsistent({});
		expect(await watchRow(a, 'ACME', 1)).toEqual({ unread: false });
	});

	async function projectId(key: string) {
		const [row] = await db.select({ id: project.id }).from(project).where(eq(project.key, key));
		return row.id;
	}
});
