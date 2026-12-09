import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { mentionToken } from '#lib/mentions.ts';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { issue, notification, user } from '../db/schema';
import { addComment, editComment, listComments } from '../services/comments';
import { createIssue, moveIssue, updateIssue } from '../services/issues';
import { addMember, removeMember } from '../services/projects';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';

describe('services → notify', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let member: Actor, guest: Actor, other: Actor, admin: Actor;
	/** テストで足した人（got() で名前に直す） */
	let extra: Actor[];
	const as = (a: Actor) => ctxOf(base, a);
	const got = async () =>
		(await db.select().from(notification))
			.map(
				(n) =>
					`${[member, guest, other, admin, ...extra].find((u) => u.id === n.userId)!.name}:${n.type}`
			)
			.sort();

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		member = await seedUser(db, 'member', 'member');
		guest = await seedUser(db, 'guest', 'guest');
		other = await seedUser(db, 'member', 'other');
		// 参加の行のない管理者
		admin = await seedUser(db, 'admin', 'admin');
		extra = [];
		await seedProject(db, { key: 'ACME', members: [member, guest, other] });
	});

	it('起票時に担当者を指定すると assigned', async () => {
		await createIssue(as(member), 'ACME', { title: 'A', assigneeIds: [guest.id] });
		expect(await got()).toEqual(['guest:assigned']);
	});

	it('担当とステータスを同時に変えると、新担当は assigned、他の関係者は status_changed', async () => {
		await createIssue(as(guest), 'ACME', { title: 'A' });
		await updateIssue(as(member), 'ACME', 1, { assigneeIds: [other.id], status: 'in_progress' });
		expect(await got()).toEqual(['guest:status_changed', 'other:assigned']);
	});

	it('担当者を足したときは、新しく担当になった人だけ assigned', async () => {
		await createIssue(as(member), 'ACME', { title: 'A', assigneeIds: [guest.id] });
		await db.delete(notification);
		await updateIssue(as(member), 'ACME', 1, { assigneeIds: [guest.id, other.id] });
		expect(await got()).toEqual(['other:assigned']);
	});

	it('タイトルだけの変更では通知しない', async () => {
		await createIssue(as(guest), 'ACME', { title: 'A' });
		await updateIssue(as(member), 'ACME', 1, { title: 'B' });
		expect(await got()).toEqual([]);
	});

	it('説明の編集で増えたメンションだけ通知する', async () => {
		await createIssue(as(member), 'ACME', { title: 'A', description: mentionToken(guest) });
		expect(await got()).toEqual(['guest:mentioned']);
		await updateIssue(as(member), 'ACME', 1, {
			description: `${mentionToken(guest)} ${mentionToken(other)}`
		});
		expect(await got()).toEqual(['guest:mentioned', 'other:mentioned']);
	});

	it('カンバンで列を移ると status_changed、同じ列の並び替えでは通知しない', async () => {
		await createIssue(as(guest), 'ACME', { title: 'A' });
		await createIssue(as(guest), 'ACME', { title: 'B' });
		const [a] = await db.select().from(issue);
		await moveIssue(as(member), 'ACME', {
			issueId: a.id,
			status: 'todo',
			beforeId: '',
			afterId: ''
		});
		expect(await got()).toEqual([]);
		await moveIssue(as(member), 'ACME', { issueId: a.id, status: 'done' });
		expect(await got()).toEqual(['guest:status_changed']);
	});

	it('コメントで関係者に commented、メンションされた人に mentioned', async () => {
		await createIssue(as(guest), 'ACME', { title: 'A' });
		await addComment(as(member), 'ACME', 1, { body: `${mentionToken(other)} お願いします` });
		expect(await got()).toEqual(['guest:commented', 'other:mentioned']);
	});

	it('コメントをメンションを変えずに編集しても再通知しない。増やせば増えた分だけ', async () => {
		await createIssue(as(guest), 'ACME', { title: 'A' });
		await addComment(as(member), 'ACME', 1, { body: mentionToken(other) });
		const [c] = await listComments(as(member), 'ACME', 1);
		await editComment(as(member), 'ACME', 1, c.id, { body: `${mentionToken(other)} 誤字修正` });
		expect(await got()).toEqual(['guest:commented', 'other:mentioned']);
		await editComment(as(member), 'ACME', 1, c.id, {
			body: `${mentionToken(other)} ${mentionToken(guest)}`
		});
		expect(await got()).toEqual(['guest:commented', 'guest:mentioned', 'other:mentioned']);
	});

	it('プロジェクトを抜けた人には、コメントしていても保存で通知しない', async () => {
		await createIssue(as(guest), 'ACME', { title: 'A' });
		await addComment(as(other), 'ACME', 1, { body: 'コメント' });
		await removeMember(as(admin), 'ACME', other.id);
		await db.delete(notification);
		await updateIssue(as(member), 'ACME', 1, { status: 'in_progress' });
		expect(await got()).toEqual(['guest:status_changed']);
	});

	it('参加していない人・無効化された人を本文でメンションして保存しても通知しない', async () => {
		const outsider = await seedUser(db, 'member', 'outsider');
		const disabled = await seedUser(db, 'member', 'disabled');
		extra.push(outsider, disabled);
		await addMember(as(admin), 'ACME', disabled.id);
		await db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, disabled.id));
		await createIssue(as(member), 'ACME', { title: 'A' });
		await updateIssue(as(member), 'ACME', 1, {
			description: [outsider, disabled, guest].map(mentionToken).join(' ')
		});
		expect(await got()).toEqual(['guest:mentioned']);
	});

	it('参加していない管理者も担当にでき、通知が届く', async () => {
		await createIssue(as(member), 'ACME', { title: 'A', assigneeIds: [admin.id] });
		expect(await got()).toEqual(['admin:assigned']);
	});

	it('コメント・カンバン移動で、登録者・担当者・コメントした人（参加していない管理者を含む）に通知する', async () => {
		await createIssue(as(guest), 'ACME', { title: 'A', assigneeIds: [other.id] });
		await addComment(as(admin), 'ACME', 1, { body: 'コメント' });
		await db.delete(notification);
		await addComment(as(member), 'ACME', 1, { body: 'コメント 2' });
		expect(await got()).toEqual(['admin:commented', 'guest:commented', 'other:commented']);
		await db.delete(notification);
		const [a] = await db.select().from(issue);
		await moveIssue(as(member), 'ACME', { issueId: a.id, status: 'done' });
		expect(await got()).toEqual([
			'admin:status_changed',
			'guest:status_changed',
			'other:status_changed'
		]);
	});

	it('参加していない管理者を、説明やコメントでメンションすると通知が届く', async () => {
		await createIssue(as(guest), 'ACME', { title: 'A' });
		await updateIssue(as(member), 'ACME', 1, { description: mentionToken(admin) });
		expect(await got()).toEqual(['admin:mentioned']);
		await db.delete(notification);
		await addComment(as(member), 'ACME', 1, { body: mentionToken(admin) });
		expect(await got()).toEqual(['admin:mentioned', 'guest:commented']);
	});

	it('プロジェクトを抜けた人には、コメントしていてもコメント・カンバン移動で通知しない', async () => {
		await createIssue(as(guest), 'ACME', { title: 'A' });
		await addComment(as(other), 'ACME', 1, { body: 'コメント' });
		await removeMember(as(admin), 'ACME', other.id);
		await db.delete(notification);
		await addComment(as(member), 'ACME', 1, { body: 'コメント 2' });
		expect(await got()).toEqual(['guest:commented']);
		await db.delete(notification);
		const [a] = await db.select().from(issue);
		await moveIssue(as(member), 'ACME', { issueId: a.id, status: 'done' });
		expect(await got()).toEqual(['guest:status_changed']);
	});
});
