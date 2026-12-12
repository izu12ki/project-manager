import { and, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { issue, project, projectMember, projectTeam, team, teamMember, user } from '../db/schema';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import { createIssue } from './issues';
import { addMember, listProjects, setProjectArchived } from './projects';
import {
	addProjectTeam,
	addProjectTeams,
	addTeamMember,
	addTeamMembers,
	createTeam,
	deleteTeam,
	getTeamDetail,
	getTeamList,
	removeProjectTeam,
	removeTeamMember,
	renameTeam
} from './teams';
import { changeUserRole, disableUser } from './users';

describe('teams', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, u1: Actor, u2: Actor, u3: Actor;
	const as = (actor: Actor) => ctxOf(base, actor);
	const newTeam = async (name: string, members: Actor[] = []) => {
		const { id } = await createTeam(as(admin), { name });
		for (const m of members) await addTeamMember(as(admin), id, m.id);
		return id;
	};

	/** プロジェクトの参加の行（名前順。direct も見る） */
	async function rowsOf(key: string) {
		return db
			.select({ name: user.name, direct: projectMember.direct })
			.from(projectMember)
			.innerJoin(project, eq(project.id, projectMember.projectId))
			.innerJoin(user, eq(user.id, projectMember.userId))
			.where(eq(project.key, key))
			.orderBy(user.name);
	}
	const namesOf = async (key: string) => (await rowsOf(key)).map((r) => r.name);

	/** project_member の全行が「direct の行 ∪ project_team ⋈ team_member」と一致する */
	async function expectConsistent(label?: string) {
		const pair = (r: { projectId: string; userId: string }) => `${r.projectId} ${r.userId}`;
		const rows = await db
			.select({
				projectId: projectMember.projectId,
				userId: projectMember.userId,
				direct: projectMember.direct
			})
			.from(projectMember);
		const viaTeam = await db
			.select({ projectId: projectTeam.projectId, userId: teamMember.userId })
			.from(projectTeam)
			.innerJoin(teamMember, eq(teamMember.teamId, projectTeam.teamId));
		const expected = new Set([...rows.filter((r) => r.direct), ...viaTeam].map(pair));
		expect(rows.map(pair).sort(), label).toEqual([...expected].sort());
	}

	async function assigneesOf(key: string, number: number) {
		const [row] = await db
			.select({ ids: issue.assigneeIds })
			.from(issue)
			.innerJoin(project, eq(project.id, issue.projectId))
			.where(and(eq(project.key, key), eq(issue.number, number)));
		return row.ids;
	}

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin', 'admin');
		u1 = await seedUser(db, 'member', 'u1');
		u2 = await seedUser(db, 'guest', 'u2');
		u3 = await seedUser(db, 'member', 'u3');
	});

	it('チームをプロジェクトに入れると、メンバーが参加者になる', async () => {
		await seedProject(db, { key: 'ACME' });
		const t = await newTeam('開発', [u1, u2]);
		await addProjectTeam(as(admin), 'ACME', t);
		await addProjectTeam(as(admin), 'ACME', t); // 2 回目は何もしない
		expect(await rowsOf('ACME')).toEqual([
			{ name: 'u1', direct: false },
			{ name: 'u2', direct: false }
		]);
		expect((await listProjects(as(u1))).map((p) => p.key)).toEqual(['ACME']);
		await expectConsistent();
	});

	it('プロジェクトに何チームもまとめて入れられる。ないチームが 1 つでもあれば何も入れない', async () => {
		await seedProject(db, { key: 'ACME' });
		await addMember(as(admin), 'ACME', u3.id);
		const dev = await newTeam('開発', [u1, u2]);
		const ops = await newTeam('運用', [u2, u3]);
		const empty = await newTeam('空');
		for (const ids of [[dev, uuidv7()], []]) {
			await expect(addProjectTeams(as(admin), 'ACME', ids)).rejects.toMatchObject({
				code: ids.length === 0 ? 'validation' : 'not_found'
			});
		}
		expect(await db.select().from(projectTeam)).toEqual([]);

		await addProjectTeams(as(admin), 'ACME', [dev, ops, empty, dev]);
		expect((await db.select().from(projectTeam)).map((r) => r.teamId).sort()).toEqual(
			[dev, ops, empty].sort()
		);
		expect(await rowsOf('ACME')).toEqual([
			{ name: 'u1', direct: false },
			{ name: 'u2', direct: false },
			{ name: 'u3', direct: true }
		]);
		await expect(addProjectTeams(as(u1), 'ACME', [dev])).rejects.toMatchObject({
			code: 'forbidden'
		});
		await expectConsistent();
	});

	it('チームに人を入れると、チームが入っている全プロジェクトに参加する', async () => {
		await seedProject(db, { key: 'ACME' });
		await seedProject(db, { key: 'BETA' });
		await seedProject(db, { key: 'GAMMA' });
		const t = await newTeam('開発');
		await addProjectTeam(as(admin), 'ACME', t);
		await addProjectTeam(as(admin), 'BETA', t);
		await addTeamMember(as(admin), t, u1.id);
		await addTeamMember(as(admin), t, u1.id); // 2 回目は何もしない
		expect(await rowsOf('ACME')).toEqual([{ name: 'u1', direct: false }]);
		expect(await rowsOf('BETA')).toEqual([{ name: 'u1', direct: false }]);
		expect(await namesOf('GAMMA')).toEqual([]);
		await expectConsistent();
	});

	it('チームから外すと、チーム経由でだけ入っていたプロジェクトから外れ、担当も外れる', async () => {
		await seedProject(db, { key: 'ACME' });
		const t = await newTeam('開発', [u1, u2]);
		await addProjectTeam(as(admin), 'ACME', t);
		await createIssue(as(admin), 'ACME', { title: 'a', assigneeIds: [u1.id, u2.id] });
		await removeTeamMember(as(admin), t, u1.id);
		expect(await namesOf('ACME')).toEqual(['u2']);
		expect(await assigneesOf('ACME', 1)).toEqual([u2.id]);
		expect(await listProjects(as(u1))).toEqual([]);
		await expectConsistent();
	});

	it('個人として追加した人は、チームから外しても・チームをプロジェクトから外しても残る', async () => {
		await seedProject(db, { key: 'ACME', members: [u1] });
		const t = await newTeam('開発', [u1, u2]);
		await addProjectTeam(as(admin), 'ACME', t);
		// 個人として入っている行は direct のまま
		expect(await rowsOf('ACME')).toEqual([
			{ name: 'u1', direct: true },
			{ name: 'u2', direct: false }
		]);
		await removeTeamMember(as(admin), t, u1.id);
		expect(await rowsOf('ACME')).toEqual([
			{ name: 'u1', direct: true },
			{ name: 'u2', direct: false }
		]);
		await expectConsistent();
		await addTeamMember(as(admin), t, u1.id);
		await removeProjectTeam(as(admin), 'ACME', t);
		expect(await rowsOf('ACME')).toEqual([{ name: 'u1', direct: true }]);
		await expectConsistent();
	});

	it('別のチームでも入っている人は残る', async () => {
		await seedProject(db, { key: 'ACME' });
		const t1 = await newTeam('開発', [u1]);
		const t2 = await newTeam('営業', [u1]);
		await addProjectTeam(as(admin), 'ACME', t1);
		await addProjectTeam(as(admin), 'ACME', t2);

		await removeTeamMember(as(admin), t1, u1.id);
		expect(await namesOf('ACME')).toEqual(['u1']);
		await expectConsistent();

		await addTeamMember(as(admin), t1, u1.id);
		await removeProjectTeam(as(admin), 'ACME', t1);
		expect(await namesOf('ACME')).toEqual(['u1']);
		await expectConsistent();

		await addProjectTeam(as(admin), 'ACME', t1);
		await deleteTeam(as(admin), t2);
		expect(await rowsOf('ACME')).toEqual([{ name: 'u1', direct: false }]);
		await expectConsistent();
	});

	it('チームを消すと、チーム経由でだけ入っていた人が外れる。チームの行・関係の行も消える', async () => {
		await seedProject(db, { key: 'ACME', members: [u1] });
		await seedProject(db, { key: 'BETA' });
		const t = await newTeam('開発', [u1, u2]);
		const other = await newTeam('営業', [u3]);
		await addProjectTeam(as(admin), 'ACME', t);
		await addProjectTeam(as(admin), 'BETA', t);
		await addProjectTeam(as(admin), 'ACME', other);

		await deleteTeam(as(admin), t);
		expect(await rowsOf('ACME')).toEqual([
			{ name: 'u1', direct: true },
			{ name: 'u3', direct: false }
		]);
		expect(await namesOf('BETA')).toEqual([]);
		expect(await db.select().from(team).where(eq(team.id, t))).toEqual([]);
		expect(await db.select().from(teamMember).where(eq(teamMember.teamId, t))).toEqual([]);
		expect(await db.select().from(projectTeam).where(eq(projectTeam.teamId, t))).toEqual([]);
		// ほかのチームには触らない
		expect(await db.select().from(teamMember).where(eq(teamMember.teamId, other))).toHaveLength(1);
		await expectConsistent();
		await expect(deleteTeam(as(admin), t)).rejects.toMatchObject({
			code: 'not_found',
			message: 'チームが見つかりません'
		});
	});

	it('アーカイブ済みのプロジェクトにも反映する', async () => {
		await seedProject(db, { key: 'ACME' });
		const t = await newTeam('開発', [u1]);
		await addProjectTeam(as(admin), 'ACME', t);
		await createIssue(as(admin), 'ACME', { title: 'a', assigneeIds: [u1.id] });
		await setProjectArchived(as(admin), 'ACME', true);

		await addTeamMember(as(admin), t, u2.id);
		expect(await namesOf('ACME')).toEqual(['u1', 'u2']);
		await removeTeamMember(as(admin), t, u1.id);
		expect(await namesOf('ACME')).toEqual(['u2']);
		expect(await assigneesOf('ACME', 1)).toEqual([]);
		await expectConsistent();

		await seedProject(db, { key: 'OLD', archived: true });
		await addProjectTeam(as(admin), 'OLD', t);
		expect(await namesOf('OLD')).toEqual(['u2']);
		await removeProjectTeam(as(admin), 'OLD', t);
		expect(await namesOf('OLD')).toEqual([]);
		await expectConsistent();
	});

	it('管理者もチームに入れられ、管理者から外してもチームのプロジェクトに残る', async () => {
		await seedProject(db, { key: 'ACME' });
		await seedProject(db, { key: 'BETA' });
		const admin2 = await seedUser(db, 'admin', 'admin2');
		const t = await newTeam('開発', [admin2]);
		await addProjectTeam(as(admin), 'ACME', t);
		expect(await rowsOf('ACME')).toEqual([{ name: 'admin2', direct: false }]);

		await changeUserRole(as(admin), admin2.id, 'member');
		expect((await listProjects(as({ ...admin2, role: 'member' }))).map((p) => p.key)).toEqual([
			'ACME'
		]);
		await expectConsistent();
	});

	it('チームに何人もまとめて入れられる。入れられない人が 1 人でもいれば誰も入れない', async () => {
		const t = await newTeam('開発', [u1]);
		await seedProject(db, { key: 'P1' });
		await seedProject(db, { key: 'P2' });
		await addProjectTeam(as(admin), 'P1', t);
		await addProjectTeam(as(admin), 'P2', t);
		await addMember(as(admin), 'P2', u2.id); // u2 は P2 に個人でも
		await disableUser(as(admin), u3.id);
		for (const ids of [[u2.id, u3.id], [u2.id, uuidv7()], []]) {
			await expect(addTeamMembers(as(admin), t, ids)).rejects.toMatchObject({
				code: 'validation'
			});
		}
		expect(await namesOf('P1')).toEqual(['u1']);

		await addTeamMembers(as(admin), t, [u1.id, u2.id, admin.id, u2.id]);
		expect(await rowsOf('P1')).toEqual([
			{ name: 'admin', direct: false },
			{ name: 'u1', direct: false },
			{ name: 'u2', direct: false }
		]);
		expect(await rowsOf('P2')).toEqual([
			{ name: 'admin', direct: false },
			{ name: 'u1', direct: false },
			{ name: 'u2', direct: true }
		]);
		await expect(addTeamMembers(as(u1), t, [u3.id])).rejects.toMatchObject({ code: 'forbidden' });
		await expectConsistent();
	});

	it('無効化されたユーザーはチームに入れられない', async () => {
		const t = await newTeam('開発');
		await disableUser(as(admin), u1.id);
		for (const userId of [u1.id, uuidv7()]) {
			await expect(addTeamMember(as(admin), t, userId)).rejects.toMatchObject({
				code: 'validation',
				message: '追加できないユーザーです'
			});
		}
		expect(await db.select().from(teamMember)).toEqual([]);
		await expectConsistent();
	});

	it('120 のプロジェクトに入っているチームでも足し引きできる', async () => {
		const t = await newTeam('開発', [u1]);
		for (let i = 1; i <= 120; i++) {
			const key = `P${String(i).padStart(3, '0')}`;
			await seedProject(db, { key });
			await addProjectTeam(as(admin), key, t);
		}
		const countOf = async (u: Actor) =>
			(await db.select().from(projectMember).where(eq(projectMember.userId, u.id))).length;
		expect(await countOf(u1)).toBe(120);

		await addTeamMember(as(admin), t, u2.id);
		expect(await countOf(u2)).toBe(120);
		await removeTeamMember(as(admin), t, u2.id);
		expect(await countOf(u2)).toBe(0);
		await deleteTeam(as(admin), t);
		expect(await countOf(u1)).toBe(0);
		await expectConsistent();
	});

	it('チーム名は 1〜50 文字で、同じ名前は conflict', async () => {
		for (const [name, message] of [
			['', 'チーム名を入力してください'],
			['   ', 'チーム名を入力してください'],
			['あ'.repeat(51), 'チーム名は50文字以内で入力してください']
		]) {
			await expect(createTeam(as(admin), { name })).rejects.toMatchObject({
				code: 'validation',
				message
			});
		}
		const { id } = await createTeam(as(admin), { name: ' 開発 ' });
		const { id: other } = await createTeam(as(admin), { name: 'あ'.repeat(50) });
		expect((await db.select().from(team).where(eq(team.id, id)))[0].name).toBe('開発');

		const taken = { code: 'conflict', message: '同じ名前のチームがあります' };
		await expect(createTeam(as(admin), { name: '開発' })).rejects.toMatchObject(taken);
		await expect(renameTeam(as(admin), other, { name: '開発' })).rejects.toMatchObject(taken);
		await expect(renameTeam(as(admin), id, { name: '' })).rejects.toMatchObject({
			code: 'validation',
			message: 'チーム名を入力してください'
		});
		await renameTeam(as(admin), id, { name: '開発部' });
		expect((await db.select().from(team).where(eq(team.id, id)))[0].name).toBe('開発部');
		await renameTeam(as(admin), id, { name: '開発部' }); // 同じ名前のままでもよい
		await expect(renameTeam(as(admin), uuidv7(), { name: '新' })).rejects.toMatchObject({
			code: 'not_found',
			message: 'チームが見つかりません'
		});
		await expectConsistent();
	});

	it('管理者以外は操作できない', async () => {
		await seedProject(db, { key: 'ACME', members: [u1] });
		const t = await newTeam('開発', [u1]);
		const ctx = as(u1);
		for (const call of [
			() => createTeam(ctx, { name: '営業' }),
			() => renameTeam(ctx, t, { name: '営業' }),
			() => deleteTeam(ctx, t),
			() => addTeamMember(ctx, t, u2.id),
			() => removeTeamMember(ctx, t, u1.id),
			() => addProjectTeam(ctx, 'ACME', t),
			() => removeProjectTeam(ctx, 'ACME', t)
		]) {
			await expect(call()).rejects.toMatchObject({ code: 'forbidden' });
		}
		expect(await db.select().from(team)).toHaveLength(1);
		expect(await db.select().from(teamMember)).toHaveLength(1);
		expect(await db.select().from(projectTeam)).toEqual([]);
		await expectConsistent();
	});

	it('操作を混ぜても参加の行がずれない', async () => {
		await seedProject(db, { key: 'P1' });
		await seedProject(db, { key: 'P2' });
		const t1 = await newTeam('T1', [u1, u2]);
		const t2 = await newTeam('T2', [u2, u3]);
		await addProjectTeam(as(admin), 'P1', t1);
		await expectConsistent('P1 に T1');
		await addProjectTeam(as(admin), 'P1', t2);
		await expectConsistent('P1 に T2');
		await addProjectTeam(as(admin), 'P2', t1);
		await expectConsistent('P2 に T1');
		await addMember(as(admin), 'P1', u1.id);
		await expectConsistent('u1 を P1 に個人で追加');
		await removeTeamMember(as(admin), t1, u2.id);
		await expectConsistent('T1 から u2 を外す');
		// P1 には T2 経由で残り、P2 からは外れる
		expect(await namesOf('P1')).toEqual(['u1', 'u2', 'u3']);
		expect(await namesOf('P2')).toEqual(['u1']);
		await removeProjectTeam(as(admin), 'P1', t2);
		await expectConsistent('T2 を P1 から外す');
		await deleteTeam(as(admin), t1);
		await expectConsistent('T1 を消す');
		expect(await rowsOf('P1')).toEqual([{ name: 'u1', direct: true }]);
		expect(await namesOf('P2')).toEqual([]);

		const notFound = { code: 'not_found', message: 'チームが見つかりません' };
		await expect(addTeamMember(as(admin), t1, u3.id)).rejects.toMatchObject(notFound);
		await expect(removeTeamMember(as(admin), t1, u3.id)).rejects.toMatchObject(notFound);
		await expect(addProjectTeam(as(admin), 'P1', t1)).rejects.toMatchObject(notFound);
		await expect(removeProjectTeam(as(admin), 'P1', t1)).rejects.toMatchObject(notFound);
		await expectConsistent();
	});

	it('getTeamDetail の leaves は、個人で追加した人・別のチームでもいる人・管理者では空', async () => {
		await seedProject(db, { key: 'P1', name: 'Bravo' });
		await seedProject(db, { key: 'P2', name: 'Alpha' });
		const t = await newTeam('開発', [u1, u2, u3, admin]);
		const other = await newTeam('別', [u3]);
		await addProjectTeam(as(admin), 'P1', t);
		await addProjectTeam(as(admin), 'P2', t);
		await addProjectTeam(as(admin), 'P1', other);
		await addMember(as(admin), 'P2', u2.id); // u2 は P2 に個人でも
		const detail = await getTeamDetail(as(admin), t);
		expect(detail.team).toEqual({ id: t, name: '開発' });
		expect(detail.members.map((m) => [m.name, m.leaves.map((l) => l.key)])).toEqual([
			['admin', []],
			['u1', ['P2', 'P1']], // プロジェクト名順（Alpha, Bravo）
			['u2', ['P1']], // P2 には個人で入っている
			['u3', ['P2']] // P1 には別のチームでもいる
		]);
		expect(detail.members[1].leaves).toEqual([
			{ key: 'P2', name: 'Alpha' },
			{ key: 'P1', name: 'Bravo' }
		]);
		expect(detail.members[1]).toMatchObject({ role: 'member', disabled: false });
		expect(detail.projects).toEqual([
			{ key: 'P2', name: 'Alpha', archived: false },
			{ key: 'P1', name: 'Bravo', archived: false }
		]);
	});

	it('getTeamDetail の candidates は、無効化されていない、チームにいない人', async () => {
		const t = await newTeam('開発', [u1]);
		await disableUser(as(admin), u3.id);
		const detail = await getTeamDetail(as(admin), t);
		expect(detail.candidates.map((c) => c.name)).toEqual(['admin', 'u2']);
		await disableUser(as(admin), u1.id);
		expect((await getTeamDetail(as(admin), t)).members[0]).toMatchObject({ disabled: true });
		await expect(getTeamDetail(as(admin), uuidv7())).rejects.toMatchObject({ code: 'not_found' });
		await expect(getTeamDetail(as(u1), t)).rejects.toMatchObject({ code: 'forbidden' });
	});

	it('deleteLeaves は外れる人とプロジェクトを出す', async () => {
		await seedProject(db, { key: 'P1', name: 'Bravo' });
		await seedProject(db, { key: 'P2', name: 'Alpha', archived: true });
		const t = await newTeam('開発', [u1, u2, u3, admin]);
		await addProjectTeam(as(admin), 'P1', t);
		await addProjectTeam(as(admin), 'P2', t);
		await addMember(as(admin), 'P1', u2.id);
		const other = await newTeam('別', [u3]);
		await addProjectTeam(as(admin), 'P2', other);
		const { deleteLeaves } = await getTeamDetail(as(admin), t);
		expect(deleteLeaves).toEqual([
			{ userName: 'u1', projects: ['Alpha', 'Bravo'] },
			{ userName: 'u2', projects: ['Alpha'] },
			{ userName: 'u3', projects: ['Bravo'] }
		]);
		// 実際に消すと、その人たちが外れる
		await deleteTeam(as(admin), t);
		expect(await namesOf('P1')).toEqual(['u2']);
		expect(await namesOf('P2')).toEqual(['u3']); // 管理者の参加の行も消える（全プロジェクトは見える）
	});

	it('getTeamList の人数とプロジェクト数', async () => {
		await seedProject(db, { key: 'P1' });
		await seedProject(db, { key: 'P2' });
		const b = await newTeam('B 営業', [u1, u2]);
		await newTeam('A 開発');
		await addProjectTeam(as(admin), 'P1', b);
		await addProjectTeam(as(admin), 'P2', b);
		expect(await getTeamList(as(admin))).toEqual([
			{ id: expect.any(String), name: 'A 開発', memberCount: 0, projectCount: 0 },
			{ id: b, name: 'B 営業', memberCount: 2, projectCount: 2 }
		]);
		await expect(getTeamList(as(u1))).rejects.toMatchObject({ code: 'forbidden' });
	});
});
