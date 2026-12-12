// チーム（ユーザーの集まり）。プロジェクトに入れると、メンバーがそのプロジェクトの参加者になる。
// 参加は今までどおり project_member の行で持ち、次の関係をチームの操作ごとに同じ batch で保つ（読む側は変わらない）。
//   project_member に (p, u) の行がある ⇔ direct が真、または p に入っているチームのどれかに u がいる
// 外すときは、先に参加の行を消し、それから関係の行を消す。消すのは「direct が偽」で「外すチーム以外の経路がない」行だけ。
// 担当から外す・未読を既読にするのは project_member のトリガーが行う。行の数に比例する IN リストは作らない（D1 の変数は 100 個まで）
import { and, asc, eq, isNull, not, sql, type SQL } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import * as v from 'valibot';
import { authorize, type Role } from '../authz';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { inList } from '../db/limits';
import { project, projectMember, projectTeam, team, teamMember, user } from '../db/schema';
import { AppError, isUniqueViolation } from '../errors';
import { parse } from '../validation';
import { requireProject } from './projects';
import { teamPathExists } from './team-path';

export const TeamNameSchema = v.pipe(
	v.string(),
	v.trim(),
	v.minLength(1, 'チーム名を入力してください'),
	v.maxLength(50, 'チーム名は50文字以内で入力してください')
);
const TeamInput = v.object({ name: TeamNameSchema });

const NAME_TAKEN = '同じ名前のチームがあります';
const nameTaken = () => new AppError('conflict', NAME_TAKEN, { name: [NAME_TAKEN] });
const teamNotFound = () => new AppError('not_found', 'チームが見つかりません');

/** 範囲（range の条件をすべて満たす）の参加の行のうち、チーム経由でだけ入っていて teamId のほかに経路がないものを消す文 */
function leaveDelete(db: DB, teamId: string, ...range: [SQL, ...SQL[]]) {
	return db
		.delete(projectMember)
		.where(and(eq(projectMember.direct, false), ...range, not(teamPathExists(teamId))));
}

const membersOf = (db: DB, teamId: string) =>
	db.select({ id: teamMember.userId }).from(teamMember).where(eq(teamMember.teamId, teamId));
const projectsOf = (db: DB, teamId: string) =>
	db.select({ id: projectTeam.projectId }).from(projectTeam).where(eq(projectTeam.teamId, teamId));

async function requireTeam(ctx: AppContext, teamId: string): Promise<void> {
	const [row] = await ctx.db.select({ id: team.id }).from(team).where(eq(team.id, teamId));
	if (!row) throw teamNotFound();
}

export async function createTeam(ctx: AppContext, input: unknown): Promise<{ id: string }> {
	authorize(ctx.actor, 'user:manage');
	const { name } = parse(TeamInput, input);
	const id = uuidv7();
	try {
		await ctx.db.insert(team).values({ id, name });
	} catch (e) {
		if (isUniqueViolation(e, 'team.name')) throw nameTaken();
		throw e;
	}
	return { id };
}

export async function renameTeam(ctx: AppContext, teamId: string, input: unknown): Promise<void> {
	authorize(ctx.actor, 'user:manage');
	const { name } = parse(TeamInput, input);
	let updated: { id: string }[];
	try {
		updated = await ctx.db
			.update(team)
			.set({ name })
			.where(eq(team.id, teamId))
			.returning({ id: team.id });
	} catch (e) {
		if (isUniqueViolation(e, 'team.name')) throw nameTaken();
		throw e;
	}
	if (updated.length === 0) throw teamNotFound();
}

/** チームを消す。チーム経由でだけ入っていた人は、チームが入っていたプロジェクトから外れる */
export async function deleteTeam(ctx: AppContext, teamId: string): Promise<void> {
	authorize(ctx.actor, 'user:manage');
	// チームがなければ、どの文も何も変えない。team_member・project_team・invitation_team の行は ON DELETE CASCADE で消える
	const [, deleted] = await ctx.db.batch([
		leaveDelete(
			ctx.db,
			teamId,
			inList(projectMember.projectId, projectsOf(ctx.db, teamId)),
			inList(projectMember.userId, membersOf(ctx.db, teamId))
		),
		ctx.db.delete(team).where(eq(team.id, teamId)).returning({ id: team.id })
	]);
	if (deleted.length === 0) throw teamNotFound();
}

export async function addTeamMember(
	ctx: AppContext,
	teamId: string,
	userId: string
): Promise<void> {
	await addTeamMembers(ctx, teamId, [userId]);
}

/**
 * チームに何人もまとめて入れ、チームが入っている全プロジェクトに参加させる（既にいれば何もしない）。
 * 管理者・ゲスト・閲覧者も入れられる（管理者も参加の行を持ち、管理者から外れてもチームのプロジェクトに残る）。
 * 入れられない人が 1 人でもいれば、誰も入れない
 */
export async function addTeamMembers(
	ctx: AppContext,
	teamId: string,
	userIds: string[]
): Promise<void> {
	authorize(ctx.actor, 'user:manage');
	await requireTeam(ctx, teamId);
	const ids = [...new Set(userIds)];
	if (ids.length === 0) throw new AppError('validation', '追加するユーザーを選んでください');
	const found = await ctx.db
		.select({ disabledAt: user.disabledAt })
		.from(user)
		.where(inList(user.id, ids));
	if (found.length !== ids.length || found.some((u) => u.disabledAt)) {
		throw new AppError('validation', '追加できないユーザーです');
	}
	// 人数・プロジェクト数によらず変数を増やさないよう、user と project_team から選んで入れる
	await ctx.db.batch([
		ctx.db
			.insert(teamMember)
			.select(
				ctx.db
					.select({ teamId: sql<string>`${teamId}`.as('team_id'), userId: user.id })
					.from(user)
					.where(inList(user.id, ids))
			)
			.onConflictDoNothing(),
		ctx.db
			.insert(projectMember)
			.select(
				ctx.db
					.select({
						projectId: projectTeam.projectId,
						userId: user.id,
						direct: sql<boolean>`0`.as('direct')
					})
					.from(projectTeam)
					.innerJoin(user, inList(user.id, ids))
					.where(eq(projectTeam.teamId, teamId))
			)
			.onConflictDoNothing()
	]);
}

/** チームから人を外す。チーム経由でだけ入っていたプロジェクトからも外れる */
export async function removeTeamMember(
	ctx: AppContext,
	teamId: string,
	userId: string
): Promise<void> {
	authorize(ctx.actor, 'user:manage');
	await requireTeam(ctx, teamId);
	await ctx.db.batch([
		leaveDelete(
			ctx.db,
			teamId,
			eq(projectMember.userId, userId),
			inList(projectMember.projectId, projectsOf(ctx.db, teamId))
		),
		ctx.db
			.delete(teamMember)
			.where(and(eq(teamMember.teamId, teamId), eq(teamMember.userId, userId)))
	]);
}

export async function addProjectTeam(ctx: AppContext, key: string, teamId: string): Promise<void> {
	await addProjectTeams(ctx, key, [teamId]);
}

/**
 * プロジェクトに何チームもまとめて入れ、メンバーを参加させる（既に入っていれば何もしない）。
 * 既に参加している人の行はそのまま（個人として追加した人は direct のまま）。アーカイブ済みのプロジェクトにも入れられる。
 * ないチームが 1 つでもあれば、何も入れない
 */
export async function addProjectTeams(
	ctx: AppContext,
	key: string,
	teamIds: string[]
): Promise<void> {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	const ids = [...new Set(teamIds)];
	if (ids.length === 0) throw new AppError('validation', '追加するチームを選んでください');
	const found = await ctx.db.select({ id: team.id }).from(team).where(inList(team.id, ids));
	if (found.length !== ids.length) throw teamNotFound();
	// チーム数・人数によらず変数を増やさないよう、team と team_member から選んで入れる
	await ctx.db.batch([
		ctx.db
			.insert(projectTeam)
			.select(
				ctx.db
					.select({ projectId: sql<string>`${p.id}`.as('project_id'), teamId: team.id })
					.from(team)
					.where(inList(team.id, ids))
			)
			.onConflictDoNothing(),
		// 2 つのチームにいる人も 1 行にする
		ctx.db
			.insert(projectMember)
			.select(
				ctx.db
					.selectDistinct({
						projectId: sql<string>`${p.id}`.as('project_id'),
						userId: teamMember.userId,
						direct: sql<boolean>`0`.as('direct')
					})
					.from(teamMember)
					.where(inList(teamMember.teamId, ids))
			)
			.onConflictDoNothing()
	]);
}

/** プロジェクトからチームを外す。チーム経由でだけ入っていた人は、そのプロジェクトから外れる */
export async function removeProjectTeam(
	ctx: AppContext,
	key: string,
	teamId: string
): Promise<void> {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	await requireTeam(ctx, teamId);
	await ctx.db.batch([
		leaveDelete(
			ctx.db,
			teamId,
			eq(projectMember.projectId, p.id),
			inList(projectMember.userId, membersOf(ctx.db, teamId))
		),
		ctx.db
			.delete(projectTeam)
			.where(and(eq(projectTeam.projectId, p.id), eq(projectTeam.teamId, teamId)))
	]);
}

/** チームの一覧（名前順）。人数とプロジェクト数つき */
export async function getTeamList(
	ctx: AppContext
): Promise<{ id: string; name: string; memberCount: number; projectCount: number }[]> {
	authorize(ctx.actor, 'user:manage');
	return ctx.db
		.select({
			id: team.id,
			name: team.name,
			memberCount: sql<number>`(select count(*) from ${teamMember} where ${teamMember.teamId} = ${team.id})`,
			projectCount: sql<number>`(select count(*) from ${projectTeam} where ${projectTeam.teamId} = ${team.id})`
		})
		.from(team)
		.orderBy(asc(team.name));
}

export type TeamDetail = {
	team: { id: string; name: string };
	members: {
		id: string;
		name: string;
		email: string;
		role: Role;
		disabled: boolean;
		/** この人をチームから外したときに外れるプロジェクト（プロジェクト名順） */
		leaves: { key: string; name: string }[];
	}[];
	projects: { key: string; name: string; archived: boolean }[];
	/** 無効化されていない、チームにいない人 */
	candidates: { id: string; name: string; email: string; role: Role }[];
	/** チームを消したときに外れる人と、外れるプロジェクトの名前 */
	deleteLeaves: { userName: string; projects: string[] }[];
};

/** チームの詳細画面に要る行を 1 回の batch（D1 への 1 往復）で引く */
export async function getTeamDetail(ctx: AppContext, teamId: string): Promise<TeamDetail> {
	authorize(ctx.actor, 'user:manage');
	const { db } = ctx;
	const [teams, members, projects, candidates, leaveRows] = await ctx.readBatch([
		db.select({ id: team.id, name: team.name }).from(team).where(eq(team.id, teamId)),
		db
			.select({
				id: user.id,
				name: user.name,
				email: user.email,
				role: user.role,
				disabledAt: user.disabledAt
			})
			.from(teamMember)
			.innerJoin(user, eq(user.id, teamMember.userId))
			.where(eq(teamMember.teamId, teamId))
			.orderBy(asc(user.name), asc(user.id)),
		db
			.select({ key: project.key, name: project.name, archivedAt: project.archivedAt })
			.from(projectTeam)
			.innerJoin(project, eq(project.id, projectTeam.projectId))
			.where(eq(projectTeam.teamId, teamId))
			.orderBy(asc(project.name), asc(project.key)),
		db
			.select({ id: user.id, name: user.name, email: user.email, role: user.role })
			.from(user)
			.where(
				and(
					isNull(user.disabledAt),
					not(
						sql`exists (select 1 from ${teamMember} where ${teamMember.teamId} = ${teamId} and ${teamMember.userId} = ${user.id})`
					)
				)
			)
			.orderBy(asc(user.name), asc(user.id)),
		// チームから外れる（人, プロジェクト）の組。人を外すときも、チームを消すときも同じ組になる。
		// チームの全プロジェクト・全メンバーの組には、不変条件により参加の行がある
		db
			.select({
				userId: user.id,
				userName: sql<string>`${user.name}`.as('user_name'),
				projectKey: project.key,
				projectName: sql<string>`${project.name}`.as('project_name')
			})
			.from(teamMember)
			.innerJoin(projectTeam, eq(projectTeam.teamId, teamMember.teamId))
			.innerJoin(
				projectMember,
				and(
					eq(projectMember.projectId, projectTeam.projectId),
					eq(projectMember.userId, teamMember.userId)
				)
			)
			.innerJoin(user, eq(user.id, teamMember.userId))
			.innerJoin(project, eq(project.id, projectTeam.projectId))
			.where(
				and(
					eq(teamMember.teamId, teamId),
					eq(projectMember.direct, false),
					not(eq(user.role, 'admin')),
					not(teamPathExists(teamId))
				)
			)
			.orderBy(asc(project.name), asc(project.key))
	]);
	const [t] = teams;
	if (!t) throw teamNotFound();
	const leavesOf = new Map<string, { key: string; name: string }[]>();
	const byUser = new Map<string, { userName: string; projects: string[] }>();
	for (const r of leaveRows) {
		leavesOf.set(r.userId, [
			...(leavesOf.get(r.userId) ?? []),
			{ key: r.projectKey, name: r.projectName }
		]);
		const entry = byUser.get(r.userId) ?? { userName: r.userName, projects: [] };
		entry.projects.push(r.projectName);
		byUser.set(r.userId, entry);
	}
	const nameOrder = (a: { userName: string }, b: { userName: string }) =>
		a.userName < b.userName ? -1 : a.userName > b.userName ? 1 : 0;
	return {
		team: t,
		members: members.map(({ disabledAt, ...m }) => ({
			...m,
			disabled: disabledAt !== null,
			leaves: leavesOf.get(m.id) ?? []
		})),
		projects: projects.map(({ archivedAt, ...p }) => ({ ...p, archived: archivedAt !== null })),
		candidates,
		deleteLeaves: [...byUser.values()].sort(nameOrder)
	};
}
