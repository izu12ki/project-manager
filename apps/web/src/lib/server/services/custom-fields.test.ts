import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { issue } from '../db/schema';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import {
	createCustomField,
	deleteCustomField,
	listCustomFields,
	moveCustomField,
	updateCustomField
} from './custom-fields';
import { createIssueType, listIssueTypes } from './issue-fields';
import { createIssue } from './issues';

describe('custom-fields', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, member: Actor;
	const as = (a: Actor) => ctxOf(base, a);
	const list = (key = 'ACME') => listCustomFields(as(admin), key);

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin');
		member = await seedUser(db, 'member');
		await seedProject(db, { key: 'ACME', members: [member] });
		await seedProject(db, { key: 'OTHER', members: [member] });
		await createIssueType(as(admin), 'ACME', { name: 'bug', color: 'pink' });
		await createIssueType(as(admin), 'ACME', { name: 'task', color: 'blue' });
	});

	it('管理者だけが作れる。名前の重複は conflict、CSV の列名は不可', async () => {
		await expect(
			createCustomField(as(member), 'ACME', { name: 'A', type: 'text' })
		).rejects.toMatchObject({ code: 'forbidden' });
		await createCustomField(as(admin), 'ACME', { name: 'A', type: 'text' });
		await expect(
			createCustomField(as(admin), 'ACME', { name: 'A', type: 'number' })
		).rejects.toMatchObject({ code: 'conflict' });
		// 別プロジェクトなら同名でよい
		await createCustomField(as(admin), 'OTHER', { name: 'A', type: 'text' });
		for (const name of ['件名', 'コメント1']) {
			await expect(
				createCustomField(as(admin), 'ACME', { name, type: 'text' })
			).rejects.toMatchObject({
				code: 'validation',
				message: 'この名前は CSV の列名と同じなので使えません'
			});
		}
		expect((await list()).map((f) => f.name)).toEqual(['A']);
	});

	it('30 個まで', async () => {
		for (let i = 0; i < 30; i++) {
			await createCustomField(as(admin), 'ACME', { name: `F${i}`, type: 'text' });
		}
		await expect(
			createCustomField(as(admin), 'ACME', { name: 'F30', type: 'text' })
		).rejects.toMatchObject({
			code: 'validation',
			message: 'カスタム属性は1つのプロジェクトに30個までです'
		});
		expect(await list()).toHaveLength(30);
	});

	it('選択肢の決まり', async () => {
		const make = (items: { name: string }[], type = 'select') =>
			createCustomField(as(admin), 'ACME', { name: 'S', type, items });
		await expect(make([])).rejects.toMatchObject({
			code: 'validation',
			message: '選択肢を1つ以上入力してください'
		});
		await expect(
			make(Array.from({ length: 101 }, (_, i) => ({ name: `i${i}` })))
		).rejects.toMatchObject({ message: '選択肢は100個までです' });
		await expect(make([{ name: 'a' }, { name: 'a' }])).rejects.toMatchObject({
			message: '選択肢の名前が重複しています'
		});
		await expect(make([{ name: 'a,b' }])).rejects.toMatchObject({
			message: '選択肢の名前に「,」は使えません'
		});
		await expect(make([{ name: 'x'.repeat(51) }])).rejects.toMatchObject({
			message: '選択肢の名前は50文字以内で入力してください'
		});
		expect(await list()).toEqual([]);

		await createCustomField(as(admin), 'ACME', {
			name: 'T',
			type: 'text',
			items: [{ name: 'ignored' }]
		});
		await make([{ name: 'a' }, { name: 'b' }], 'multiSelect');
		const [t, s] = await list();
		expect(t.items).toEqual([]);
		expect(s.items.map((i) => i.name)).toEqual(['a', 'b']);
		expect(s.items[0].id).toBeTruthy();
	});

	it('説明は200文字まで。必須は boolean か on', async () => {
		await expect(
			createCustomField(as(admin), 'ACME', {
				name: 'A',
				type: 'text',
				description: 'x'.repeat(201)
			})
		).rejects.toMatchObject({ message: '説明は200文字以内で入力してください' });
		await createCustomField(as(admin), 'ACME', { name: 'A', type: 'text', required: 'on' });
		await createCustomField(as(admin), 'ACME', { name: 'B', type: 'text', required: true });
		await createCustomField(as(admin), 'ACME', { name: 'C', type: 'text' });
		expect((await list()).map((f) => f.required)).toEqual([true, true, false]);
	});

	it('形式は変えられない。名前・説明・必須・出す種別は変えられる', async () => {
		await createCustomField(as(admin), 'ACME', { name: '旧', type: 'text' });
		const [f] = await list();
		const [bug] = await listIssueTypes(as(admin), 'ACME');
		await updateCustomField(as(admin), 'ACME', f.id, {
			type: 'number',
			name: '新',
			description: '説明',
			required: 'on',
			issueTypeIds: [bug.id]
		});
		expect((await list())[0]).toMatchObject({
			type: 'text',
			name: '新',
			description: '説明',
			required: true,
			issueTypeIds: [bug.id]
		});
		await expect(
			updateCustomField(as(admin), 'ACME', f.id, { name: '新', issueTypeIds: ['nope'] })
		).rejects.toMatchObject({ code: 'validation', message: '課題種別が見つかりません' });
		await createCustomField(as(admin), 'ACME', { name: 'X', type: 'text' });
		await expect(updateCustomField(as(admin), 'ACME', f.id, { name: 'X' })).rejects.toMatchObject({
			code: 'conflict'
		});
		await expect(updateCustomField(as(member), 'ACME', f.id, { name: 'Y' })).rejects.toMatchObject({
			code: 'forbidden'
		});
	});

	it('選択肢の名前を変えても課題の値は保たれる', async () => {
		await createCustomField(as(admin), 'ACME', {
			name: 'S',
			type: 'select',
			items: [{ name: 'a' }, { name: 'b' }, { name: 'c' }]
		});
		const [f] = await list();
		const [a, b] = f.items;
		await createIssue(as(member), 'ACME', { title: 't' });
		await db.update(issue).set({ customValues: { [f.id]: a.id } });

		await updateCustomField(as(admin), 'ACME', f.id, {
			name: 'S',
			// a は名前を変え、b は並べ替え、c は送らない（消える）、d は新しい
			items: [
				{ id: b.id, name: 'b' },
				{ id: a.id, name: 'A2' },
				{ id: 'unknown', name: 'd' }
			]
		});
		const [after] = await list();
		expect(after.items.map((i) => i.name)).toEqual(['b', 'A2', 'd']);
		expect(after.items[1].id).toBe(a.id);
		expect(after.items[0].id).toBe(b.id);
		expect(after.items[2].id).not.toBe('unknown');
		const [row] = await db.select({ v: issue.customValues }).from(issue);
		expect(row.v).toEqual({ [f.id]: a.id });
	});

	it('並び替えと削除。削除は課題の行を書き換えない', async () => {
		for (const name of ['A', 'B', 'C']) {
			await createCustomField(as(admin), 'ACME', { name, type: 'text' });
		}
		const [a, b, c] = await list();
		await moveCustomField(as(admin), 'ACME', c.id, -1);
		expect((await list()).map((f) => f.name)).toEqual(['A', 'C', 'B']);
		await moveCustomField(as(admin), 'ACME', a.id, -1); // 端は何も起きない
		expect((await list()).map((f) => f.name)).toEqual(['A', 'C', 'B']);
		await moveCustomField(as(admin), 'ACME', a.id, 1);
		expect((await list()).map((f) => f.name)).toEqual(['C', 'A', 'B']);

		await createIssue(as(member), 'ACME', { title: 't' });
		await db.update(issue).set({ customValues: { [b.id]: 'x' } });
		await deleteCustomField(as(admin), 'ACME', b.id);
		expect((await list()).map((f) => f.name)).toEqual(['C', 'A']);
		const [row] = await db.select({ v: issue.customValues }).from(issue);
		expect(row.v).toEqual({ [b.id]: 'x' });
	});

	it('他のプロジェクトの属性は変えられない', async () => {
		await createCustomField(as(admin), 'OTHER', { name: 'O', type: 'text' });
		const [o] = await list('OTHER');
		const notFound = { code: 'not_found', message: 'カスタム属性が見つかりません' };
		await expect(updateCustomField(as(admin), 'ACME', o.id, { name: 'Z' })).rejects.toMatchObject(
			notFound
		);
		await expect(deleteCustomField(as(admin), 'ACME', o.id)).rejects.toMatchObject(notFound);
		await expect(moveCustomField(as(admin), 'ACME', o.id, 1)).rejects.toMatchObject(notFound);
		expect(await list('OTHER')).toHaveLength(1);
	});
});
