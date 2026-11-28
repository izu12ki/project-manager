import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { ISSUE_PAGE_SIZE } from '#lib/pagination.ts';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import { createIssue, deleteIssue, updateIssue } from './issues';
import { addMember, removeMember, setProjectArchived } from './projects';
import {
	countUnreadWatches,
	listWatches,
	unwatchIssue,
	updateWatchNote,
	watchIssue
} from './watches';

describe('watches', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, me: Actor, other: Actor, viewer: Actor;
	const as = (a: Actor) => ctxOf(base, a);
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

	it('countUnreadWatches は未読だけを数える', async () => {
		await watchIssue(as(me), 'ACME', 1);
		await watchIssue(as(me), 'ACME', 2);
		expect(await countUnreadWatches(as(me))).toBe(0);
		await updateIssue(as(other), 'ACME', 1, { title: '変更' });
		expect(await countUnreadWatches(as(me))).toBe(1);
		expect(await countUnreadWatches(as(other))).toBe(0);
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

	it('脱退・アーカイブ・削除で一覧と件数から消え、元に戻すと戻る', async () => {
		await watchIssue(as(me), 'ACME', 1);
		await updateIssue(as(other), 'ACME', 1, { title: '変更' });
		const counts = async () => [
			(await listWatches(as(me), {})).total,
			await countUnreadWatches(as(me))
		];
		expect(await counts()).toEqual([1, 1]);

		await removeMember(as(admin), 'ACME', me.id);
		expect(await shown(me)).toEqual([]);
		expect(await counts()).toEqual([0, 0]);
		await addMember(as(admin), 'ACME', me.id);
		expect(await counts()).toEqual([1, 1]);

		await setProjectArchived(as(admin), 'ACME', true);
		expect(await counts()).toEqual([0, 0]);
		await setProjectArchived(as(admin), 'ACME', false);
		expect(await counts()).toEqual([1, 1]);

		await deleteIssue(as(other), 'ACME', 1);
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
});
