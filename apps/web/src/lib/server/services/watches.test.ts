import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { issue as issueTable, project as projectTable } from '../db/schema';
import { ISSUE_PAGE_SIZE } from '#lib/pagination.ts';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import { addComment, editComment } from './comments';
import { getIssueDetailRows } from './issue-detail';
import { bulkUpdateIssues } from './issue-bulk';
import { createIssue, deleteIssue, moveIssue, updateIssue } from './issues';
import { markIssueRead, unreadCounts } from './notifications';
import { addMember, removeMember, setProjectArchived } from './projects';
import { listWatches, unwatchIssue, updateWatchNote, watchIssue } from './watches';

describe('watches', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, me: Actor, other: Actor, viewer: Actor;
	const as = (a: Actor) => ctxOf(base, a);
	const unreadW = async (a: Actor) => (await unreadCounts(as(a))).watching;
	const shown = async (a: Actor, filters: Parameters<typeof listWatches>[1] = {}) =>
		(await listWatches(as(a), filters)).items.map((i) => `${i.projectKey}-${i.number}`);

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin');
		me = await seedUser(db, 'member', 'me');
		other = await seedUser(db, 'member', 'other');
		viewer = await seedUser(db, 'viewer', 'viewer');
		await seedProject(db, { key: 'ACME', members: [me, other, viewer] });
		await seedProject(db, { key: 'BETA', name: 'Beta', members: [me, other] });
		await seedProject(db, { key: 'GAMMA', members: [other] });
		await createIssue(as(other), 'ACME', { title: 'A1' });
		await createIssue(as(other), 'ACME', { title: 'A2' });
		await createIssue(as(other), 'BETA', { title: 'B1' });
		await createIssue(as(other), 'GAMMA', { title: 'G1' });
	});

	it('ウォッチすると一覧に既読で出て、外すと消える。2 回付けても 1 行', async () => {
		await watchIssue(as(me), 'ACME', 1);
		await watchIssue(as(me), 'ACME', 1);
		const { items, total } = await listWatches(as(me), {});
		expect(items.map((i) => [i.number, i.title, i.unread, i.note])).toEqual([[1, 'A1', false, '']]);
		expect(total).toBe(1);
		await unwatchIssue(as(me), 'ACME', 1);
		expect((await listWatches(as(me), {})).total).toBe(0);
		// ウォッチしていない課題を外しても失敗しない
		await unwatchIssue(as(me), 'ACME', 1);
	});

	it('2 回目のウォッチは未読とメモを変えない', async () => {
		await watchIssue(as(me), 'ACME', 1);
		await updateWatchNote(as(me), 'ACME', 1, { note: 'メモ' });
		await updateIssue(as(other), 'ACME', 1, { title: '変更' });
		await watchIssue(as(me), 'ACME', 1);
		const [item] = (await listWatches(as(me), {})).items;
		expect([item.unread, item.note]).toEqual([true, 'メモ']);
	});

	it('課題の更新の新しい順。未読だけにも絞れる', async () => {
		await watchIssue(as(me), 'ACME', 1);
		await watchIssue(as(me), 'ACME', 2);
		await watchIssue(as(me), 'BETA', 1);
		await updateIssue(as(other), 'ACME', 2, { title: 'A2 変更' });
		await updateIssue(as(other), 'ACME', 1, { title: 'A1 変更' });
		expect(await shown(me)).toEqual(['ACME-1', 'ACME-2', 'BETA-1']);
		expect(await shown(me, { unread: true })).toEqual(['ACME-1', 'ACME-2']);
		expect((await listWatches(as(me), { unread: true })).total).toBe(2);
	});

	it('一覧の行にプロジェクト名とステータス名を出す', async () => {
		await watchIssue(as(me), 'BETA', 1);
		const [item] = (await listWatches(as(me), {})).items;
		expect([item.projectKey, item.projectName, item.statusName]).toEqual([
			'BETA',
			'Beta',
			'未着手'
		]);
	});

	it('ウォッチ中の未読数は未読だけを数える', async () => {
		await watchIssue(as(me), 'ACME', 1);
		await watchIssue(as(me), 'ACME', 2);
		expect(await unreadW(me)).toBe(0);
		await updateIssue(as(other), 'ACME', 1, { title: '変更' });
		expect(await unreadW(me)).toBe(1);
		expect(await unreadW(other)).toBe(0);
	});

	it('閲覧者はウォッチもメモもできない', async () => {
		await expect(watchIssue(as(viewer), 'ACME', 1)).rejects.toMatchObject({ code: 'forbidden' });
		await expect(updateWatchNote(as(viewer), 'ACME', 1, { note: 'x' })).rejects.toMatchObject({
			code: 'forbidden'
		});
	});

	it('削除した課題とアーカイブしたプロジェクトの課題はウォッチできない', async () => {
		await deleteIssue(as(other), 'ACME', 2);
		await expect(watchIssue(as(me), 'ACME', 2)).rejects.toMatchObject({ code: 'conflict' });
		await setProjectArchived(as(admin), 'BETA', true);
		await expect(watchIssue(as(me), 'BETA', 1)).rejects.toMatchObject({ code: 'conflict' });
	});

	it('参加していないプロジェクトの課題と、ない課題はウォッチできない', async () => {
		await expect(watchIssue(as(me), 'GAMMA', 1)).rejects.toMatchObject({ code: 'not_found' });
		await expect(watchIssue(as(me), 'ACME', 99)).rejects.toMatchObject({ code: 'not_found' });
	});

	it('アーカイブ・削除で一覧と件数から消え、脱退でウォッチが外れる。アーカイブを戻しても参加し直しても未読には戻らない', async () => {
		await watchIssue(as(me), 'ACME', 1);
		await updateIssue(as(other), 'ACME', 1, { title: '変更' });
		const counts = async () => [(await listWatches(as(me), {})).total, await unreadW(me)];
		expect(await counts()).toEqual([1, 1]);

		await setProjectArchived(as(admin), 'ACME', true);
		expect(await counts()).toEqual([0, 0]);
		await setProjectArchived(as(admin), 'ACME', false);
		expect(await counts()).toEqual([1, 0]);

		await updateIssue(as(other), 'ACME', 1, { title: '変更2' });
		expect(await counts()).toEqual([1, 1]);
		await deleteIssue(as(other), 'ACME', 1);
		expect(await counts()).toEqual([0, 0]);

		await watchIssue(as(me), 'ACME', 2);
		await updateIssue(as(other), 'ACME', 2, { title: '変更3' });
		expect(await counts()).toEqual([1, 1]);
		await removeMember(as(admin), 'ACME', me.id);
		expect(await shown(me)).toEqual([]);
		expect(await counts()).toEqual([0, 0]);
		await addMember(as(admin), 'ACME', me.id);
		expect(await counts()).toEqual([0, 0]);
	});

	it('管理者は参加していないプロジェクトの課題もウォッチして一覧に出せる', async () => {
		await watchIssue(as(admin), 'GAMMA', 1);
		expect(await shown(admin)).toEqual(['GAMMA-1']);
	});

	it('メモは 200 字まで。前後の空白は除く。ウォッチしていない課題には書けない', async () => {
		await watchIssue(as(me), 'ACME', 1);
		await updateWatchNote(as(me), 'ACME', 1, { note: '  来週確認  ' });
		expect((await listWatches(as(me), {})).items[0].note).toBe('来週確認');
		await updateWatchNote(as(me), 'ACME', 1, { note: 'あ'.repeat(200) });
		await expect(
			updateWatchNote(as(me), 'ACME', 1, { note: 'あ'.repeat(201) })
		).rejects.toMatchObject({ code: 'validation' });
		await expect(updateWatchNote(as(me), 'ACME', 2, { note: 'x' })).rejects.toMatchObject({
			code: 'not_found'
		});
	});

	it('ISSUE_PAGE_SIZE 件ずつのページと総数', async () => {
		for (let i = 0; i < ISSUE_PAGE_SIZE - 1; i++)
			await createIssue(as(other), 'ACME', { title: `X${i}` });
		// ACME は A1, A2 と X0〜 で ISSUE_PAGE_SIZE + 1 件
		for (let n = 1; n <= ISSUE_PAGE_SIZE + 1; n++) await watchIssue(as(me), 'ACME', n);
		const first = await listWatches(as(me), {}, 1);
		const second = await listWatches(as(me), {}, 2);
		expect([first.items.length, second.items.length, first.total]).toEqual([
			ISSUE_PAGE_SIZE,
			1,
			ISSUE_PAGE_SIZE + 1
		]);
		const all = [...first.items, ...second.items].map((i) => i.number).sort((a, b) => a - b);
		expect(all).toEqual(Array.from({ length: ISSUE_PAGE_SIZE + 1 }, (_, i) => i + 1));
	});
	describe('自分の更新と既読', () => {
		/** u の ACME-1 のウォッチが未読か */
		const unreadFor = async (u: Actor) =>
			(await listWatches(as(u), {})).items.find((i) => i.projectKey === 'ACME' && i.number === 1)
				?.unread;
		/** other を既読に戻す（課題を開く） */
		const resetOther = () => markIssueRead(as(other), 'ACME', 1);

		beforeEach(async () => {
			await watchIssue(as(me), 'ACME', 1);
			await watchIssue(as(other), 'ACME', 1);
		});

		it('自分の保存では自分は未読にならず、ほかのウォッチャーは未読になる', async () => {
			await updateIssue(as(me), 'ACME', 1, { title: 'x' });
			expect(await unreadFor(me)).toBe(false);
			expect(await unreadFor(other)).toBe(true);
		});

		it('自分のコメントの投稿・編集では自分は未読にならない', async () => {
			const { id } = await addComment(as(me), 'ACME', 1, { body: 'c' });
			expect([await unreadFor(me), await unreadFor(other)]).toEqual([false, true]);
			await resetOther();
			await editComment(as(me), 'ACME', 1, id, { body: 'c2' });
			expect([await unreadFor(me), await unreadFor(other)]).toEqual([false, true]);
		});

		it('自分のカンバンの移動（列をまたぐ）では自分は未読にならない', async () => {
			const [{ id }] = await db
				.select({ id: issueTable.id })
				.from(issueTable)
				.innerJoin(projectTable, eq(projectTable.id, issueTable.projectId))
				.where(and(eq(projectTable.key, 'ACME'), eq(issueTable.number, 1)));
			await moveIssue(as(me), 'ACME', { issueId: id, status: 'in_progress' });
			expect([await unreadFor(me), await unreadFor(other)]).toEqual([false, true]);
		});

		it('自分の一括更新では自分は未読にならない', async () => {
			await bulkUpdateIssues(
				as(me),
				'ACME',
				{ items: [{ number: 1, title: 'y' }] },
				{ dryRun: false }
			);
			expect([await unreadFor(me), await unreadFor(other)]).toEqual([false, true]);
		});

		it('markIssueRead で自分のウォッチが既読になる', async () => {
			await updateIssue(as(other), 'ACME', 1, { title: 'x' });
			expect(await unreadW(me)).toBe(1);
			await markIssueRead(as(me), 'ACME', 1);
			expect(await unreadFor(me)).toBe(false);
			expect(await unreadW(me)).toBe(0);
		});

		it('課題の詳細は、自分がウォッチしているかを返す', async () => {
			expect((await getIssueDetailRows(as(me), 'ACME', 1)).watching).toBe(true);
			expect((await getIssueDetailRows(as(me), 'ACME', 2)).watching).toBe(false);
			await unwatchIssue(as(me), 'ACME', 1);
			expect((await getIssueDetailRows(as(me), 'ACME', 1)).watching).toBe(false);
		});
	});
});
