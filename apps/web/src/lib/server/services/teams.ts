// チーム（ユーザーの集まり）。プロジェクトに入れると、メンバーがそのプロジェクトの参加者になる。
// 参加は今までどおり project_member の行で持ち、次の関係をチームの操作ごとに同じ batch で保つ（読む側は変わらない）。
//   project_member に (p, u) の行がある ⇔ direct が真、または p に入っているチームのどれかに u がいる
// 外すときは、先に参加の行を消し、それから関係の行を消す。消すのは「direct が偽」で「外すチーム以外の経路がない」行だけ。
// 担当から外す・未読を既読にするのは project_member のトリガーが行う。行の数に比例する IN リストは作らない（D1 の変数は 100 個まで）
import { and, eq, not, sql, type SQL } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import * as v from 'valibot';
import { authorize } from '../authz';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { inList } from '../db/limits';
import { projectMember, projectTeam, team, teamMember, user } from '../db/schema';
import { AppError, isUniqueViolation } from '../errors';
import { parse } from '../validation';
import { requireProject } from './projects';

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

/**
 * project_member の行について、チーム経由の経路（行のプロジェクトに入っているチームに、行の人がいる）があるか。
 * exceptTeamId を渡すと、そのチームを除いた経路に限る（外そうとしているチームのほかにも経路があるか）。
 * project_member を別名なしで読む・書く文の条件に使う
 */
export function teamPathExists(exceptTeamId?: string): SQL {
	const except =
		exceptTeamId === undefined ? sql`` : sql` and ${projectTeam.teamId} <> ${exceptTeamId}`;
	return sql`exists (select 1 from ${projectTeam} inner join ${teamMember} on ${teamMember.teamId} = ${projectTeam.teamId} where ${projectTeam.projectId} = ${projectMember.projectId} and ${teamMember.userId} = ${projectMember.userId}${except})`;
}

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

/**
 * チームに人を入れ、チームが入っている全プロジェクトに参加させる（既にいれば何もしない）。
 * 管理者・ゲスト・閲覧者も入れられる（管理者も参加の行を持ち、管理者から外れてもチームのプロジェクトに残る）
 */
export async function addTeamMember(
	ctx: AppContext,
	teamId: string,
	userId: string
): Promise<void> {
	authorize(ctx.actor, 'user:manage');
	await requireTeam(ctx, teamId);
	const [u] = await ctx.db
		.select({ disabledAt: user.disabledAt })
		.from(user)
		.where(eq(user.id, userId));
	if (!u || u.disabledAt) throw new AppError('validation', '追加できないユーザーです');
	await ctx.db.batch([
		ctx.db.insert(teamMember).values({ teamId, userId }).onConflictDoNothing(),
		ctx.db
			.insert(projectMember)
			.select(
				ctx.db
					.select({
						projectId: projectTeam.projectId,
						userId: sql<string>`${userId}`.as('user_id'),
						direct: sql<boolean>`0`.as('direct')
					})
					.from(projectTeam)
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

/**
 * プロジェクトにチームを入れ、メンバーを参加させる（既に入っていれば何もしない）。
 * 既に参加している人の行はそのまま（個人として追加した人は direct のまま）。アーカイブ済みのプロジェクトにも入れられる
 */
export async function addProjectTeam(ctx: AppContext, key: string, teamId: string): Promise<void> {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	await requireTeam(ctx, teamId);
	await ctx.db.batch([
		ctx.db.insert(projectTeam).values({ projectId: p.id, teamId }).onConflictDoNothing(),
		ctx.db
			.insert(projectMember)
			.select(
				ctx.db
					.select({
						projectId: sql<string>`${p.id}`.as('project_id'),
						userId: teamMember.userId,
						direct: sql<boolean>`0`.as('direct')
					})
					.from(teamMember)
					.where(eq(teamMember.teamId, teamId))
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
