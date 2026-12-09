// project_assignable（プロジェクトごとの担当者の候補）を project_member・project・user のトリガーが保つことを確かめる。
// project_member・project・user の表を作り直すマイグレーションでトリガーが消えると、ここが失敗する
import { eq, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../authz';
import { ofProject } from '../services/project-access';
import { addMember, assignableUsersQuery, createProject, removeMember } from '../services/projects';
import { changeUserRole, disableUser, enableUser } from '../services/users';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import type { DB } from '.';
import { project, projectAssignable, projectMember, user } from './schema';

describe('project_assignable', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, m1: Actor, m2: Actor;
	const as = (actor: Actor) => ctxOf(base, actor);

	/** トリガーが保つ候補（行がなければ undefined） */
	async function kept(key: string) {
		const [row] = await db
			.select({ users: projectAssignable.users })
			.from(projectAssignable)
			.innerJoin(project, eq(project.id, projectAssignable.projectId))
			.where(eq(project.key, key));
		return row ? (JSON.parse(row.users) as { id: string; name: string }[]) : undefined;
	}
	/** 元の表から読んだ候補 */
	async function live(key: string) {
		const rows = await assignableUsersQuery(db, ofProject(db, key));
		return rows.map(({ id, name }) => ({ id, name }));
	}
	async function expectConsistent() {
		for (const { key } of await db.select({ key: project.key }).from(project)) {
			expect(await kept(key), key).toEqual(await live(key));
		}
	}
	const namesOf = async (key: string) => (await kept(key))?.map((u) => u.name);

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin', 'admin');
		m1 = await seedUser(db, 'member', 'm1');
		m2 = await seedUser(db, 'member', 'm2');
		await seedProject(db, { key: 'ACME', members: [m1, m2] });
		await seedProject(db, { key: 'BETA', members: [m1] });
	});

	it('作ったときに、有効な参加者と管理者が名前の順で入る', async () => {
		expect(await namesOf('ACME')).toEqual(['admin', 'm1', 'm2']);
		expect(await namesOf('BETA')).toEqual(['admin', 'm1']);
		await expectConsistent();
	});

	it('参加・脱退で入れ替わる', async () => {
		await addMember(as(admin), 'BETA', m2.id);
		expect(await namesOf('BETA')).toEqual(['admin', 'm1', 'm2']);
		await expectConsistent();
		await removeMember(as(admin), 'ACME', m1.id);
		expect(await namesOf('ACME')).toEqual(['admin', 'm2']);
		await expectConsistent();
	});

	it('名前の変更は、参加しているプロジェクトにだけ及ぶ', async () => {
		await db.update(user).set({ name: 'zz' }).where(eq(user.id, m2.id));
		expect(await namesOf('ACME')).toEqual(['admin', 'm1', 'zz']);
		expect(await namesOf('BETA')).toEqual(['admin', 'm1']);
		await expectConsistent();
	});

	it('管理者の名前の変更・無効化・降格は、参加していないプロジェクトにも及ぶ', async () => {
		await db.update(user).set({ name: 'aa' }).where(eq(user.id, admin.id));
		expect(await namesOf('ACME')).toEqual(['aa', 'm1', 'm2']);
		expect(await namesOf('BETA')).toEqual(['aa', 'm1']);
		await expectConsistent();
		const admin2 = await seedUser(db, 'admin', 'admin2');
		expect(await namesOf('BETA')).toEqual(['aa', 'admin2', 'm1']);
		await disableUser(as(admin), admin2.id);
		expect(await namesOf('BETA')).toEqual(['aa', 'm1']);
		await expectConsistent();
		await enableUser(as(admin), admin2.id);
		expect(await namesOf('BETA')).toEqual(['aa', 'admin2', 'm1']);
		await changeUserRole(as(admin), admin2.id, 'member');
		expect(await namesOf('ACME')).toEqual(['aa', 'm1', 'm2']);
		expect(await namesOf('BETA')).toEqual(['aa', 'm1']);
		await expectConsistent();
	});

	it('メンバーを管理者にすると、すべてのプロジェクトに入る', async () => {
		await changeUserRole(as(admin), m2.id, 'admin');
		expect(await namesOf('BETA')).toEqual(['admin', 'm1', 'm2']);
		await expectConsistent();
	});

	it('無効化・有効化で出入りする', async () => {
		await disableUser(as(admin), m1.id);
		expect(await namesOf('ACME')).toEqual(['admin', 'm2']);
		expect(await namesOf('BETA')).toEqual(['admin']);
		await expectConsistent();
		await enableUser(as(admin), m1.id);
		expect(await namesOf('ACME')).toEqual(['admin', 'm1', 'm2']);
		expect(await namesOf('BETA')).toEqual(['admin', 'm1']);
		await expectConsistent();
	});

	it('管理者を作ると入り、無効化された管理者を作っても入らない', async () => {
		await seedUser(db, 'admin', 'a3');
		expect(await namesOf('BETA')).toEqual(['a3', 'admin', 'm1']);
		await db.insert(user).values({
			id: uuidv7(),
			name: 'a4',
			email: 'a4@example.com',
			role: 'admin',
			disabledAt: new Date()
		});
		expect(await namesOf('BETA')).toEqual(['a3', 'admin', 'm1']);
		await expectConsistent();
	});

	it('参加の行がある管理者は 1 回だけ入る', async () => {
		// 管理者は参加の行を足せないので、参加しているメンバーを管理者にする
		await changeUserRole(as(admin), m1.id, 'admin');
		expect(await namesOf('ACME')).toEqual(['admin', 'm1', 'm2']);
		await expectConsistent();
	});

	it('複数行の参加の INSERT でも保つ', async () => {
		const added = [
			await seedUser(db, 'member', 'p1'),
			await seedUser(db, 'member', 'p2'),
			await seedUser(db, 'member', 'p3')
		];
		const [{ id: betaId }] = await db
			.select({ id: project.id })
			.from(project)
			.where(eq(project.key, 'BETA'));
		await db.insert(projectMember).values(added.map((u) => ({ projectId: betaId, userId: u.id })));
		expect(await namesOf('BETA')).toEqual(['admin', 'm1', 'p1', 'p2', 'p3']);
		await expectConsistent();
	});

	it('名前に引用符・バックスラッシュ・絵文字があっても読める', async () => {
		const odd = await seedUser(db, 'member', 'O"Brien \\ 😀');
		await addMember(as(admin), 'ACME', odd.id);
		expect(await kept('ACME')).toContainEqual({ id: odd.id, name: 'O"Brien \\ 😀' });
		await expectConsistent();
	});

	it('プロジェクトを作ると行ができる', async () => {
		await createProject(as(admin), { key: 'GAMMA', name: 'Gamma', description: '' });
		expect(await namesOf('GAMMA')).toEqual(['admin']);
		await expectConsistent();
	});

	it('トリガーが 6 つある', async () => {
		const rows = await db.all<{ name: string }>(
			sql`select name from sqlite_master where type = 'trigger' and name like 'project_assignable_%' order by name`
		);
		expect(rows.map((r) => r.name)).toEqual([
			'project_assignable_member_delete',
			'project_assignable_member_insert',
			'project_assignable_project_insert',
			'project_assignable_user_delete',
			'project_assignable_user_insert',
			'project_assignable_user_update'
		]);
	});
});
