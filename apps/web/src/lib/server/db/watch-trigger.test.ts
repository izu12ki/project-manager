// watch.unread（ウォッチの未読）を issue のトリガーが立てることを確かめる。
// issue テーブルを作り直すマイグレーションでトリガーが消えると、ここが失敗する
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../authz';
import { addComment } from '../services/comments';
import { createIssue, moveIssue, updateIssue } from '../services/issues';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import type { DB } from '.';
import { issue, watch } from './schema';

describe('watch_unread トリガー', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let a: Actor, b: Actor;
	const as = (actor: Actor) => ctxOf(base, actor);
	const idOf = async (number: number) => {
		const [{ id }] = await db.select({ id: issue.id }).from(issue).where(eq(issue.number, number));
		return id;
	};
	/** u が課題番号 number をウォッチする（既読） */
	const watchAs = async (u: Actor, number: number) =>
		db.insert(watch).values({ userId: u.id, issueId: await idOf(number) });
	/** u の課題番号 number（既定は 1）のウォッチが未読か */
	const unreadOf = async (u: Actor, number = 1) => {
		const [row] = await db
			.select({ unread: watch.unread })
			.from(watch)
			.where(and(eq(watch.userId, u.id), eq(watch.issueId, await idOf(number))));
		return row?.unread;
	};

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		await seedUser(db, 'admin');
		a = await seedUser(db, 'member', 'a');
		b = await seedUser(db, 'member', 'b');
		await seedProject(db, { key: 'ACME', members: [a, b] });
		await createIssue(as(b), 'ACME', { title: 'x' });
		await createIssue(as(b), 'ACME', { title: 'y' });
		await watchAs(a, 1);
	});

	it('付けた直後は既読', async () => {
		expect(await unreadOf(a)).toBe(false);
	});

	it('件名を変えると、ウォッチしている人が未読になる', async () => {
		await updateIssue(as(b), 'ACME', 1, { title: '変更' });
		expect(await unreadOf(a)).toBe(true);
	});

	it('コメントの投稿で未読になる', async () => {
		await addComment(as(b), 'ACME', 1, { body: 'x' });
		expect(await unreadOf(a)).toBe(true);
	});

	it('カンバンの同じ列の中の並べ替えでは未読にならない', async () => {
		await moveIssue(as(b), 'ACME', {
			issueId: await idOf(1),
			status: 'todo',
			beforeId: await idOf(2)
		});
		expect(await unreadOf(a)).toBe(false);
	});

	it('カードを元の位置に落とし直しても未読にならない', async () => {
		await createIssue(as(b), 'ACME', { title: 'z' });
		await watchAs(a, 2);
		// 2 を 1 と 3 の間（元の位置）に落とす。同じ position がもう一度計算される
		await moveIssue(as(b), 'ACME', {
			issueId: await idOf(2),
			status: 'todo',
			beforeId: await idOf(1),
			afterId: await idOf(3)
		});
		expect(await unreadOf(a, 2)).toBe(false);
	});

	it('列の position の振り直しでは、変わらない課題も未読にならない', async () => {
		await createIssue(as(b), 'ACME', { title: 'z' });
		await createIssue(as(b), 'ACME', { title: 'w' });
		// 同時起票などで 2 と 3 の position が重なった列。間に落とすと列を振り直す（1 の a0 は振り直しても a0 のまま）
		await db
			.update(issue)
			.set({ position: 'a0' })
			.where(eq(issue.id, await idOf(1)));
		await db
			.update(issue)
			.set({ position: 'a1' })
			.where(eq(issue.id, await idOf(2)));
		await db
			.update(issue)
			.set({ position: 'a1' })
			.where(eq(issue.id, await idOf(3)));
		await db
			.update(issue)
			.set({ position: 'a2' })
			.where(eq(issue.id, await idOf(4)));
		await db.update(watch).set({ unread: false });
		await moveIssue(as(b), 'ACME', {
			issueId: await idOf(4),
			status: 'todo',
			beforeId: await idOf(2),
			afterId: await idOf(3)
		});
		expect(await unreadOf(a)).toBe(false);
	});

	it('列をまたぐ移動では未読になる', async () => {
		await moveIssue(as(b), 'ACME', { issueId: await idOf(1), status: 'in_progress' });
		expect(await unreadOf(a)).toBe(true);
	});

	it('ほかの課題の更新では未読にならない', async () => {
		await updateIssue(as(b), 'ACME', 2, { title: '変更' });
		expect(await unreadOf(a)).toBe(false);
	});

	it('課題が消えるとウォッチの行も消える（プロジェクトの削除の cascade）', async () => {
		await db.delete(issue).where(eq(issue.id, await idOf(1)));
		expect(await db.select().from(watch)).toEqual([]);
	});
});
