// ユーザー管理の画面（管理者だけ）に要る行を 1 回の batch（D1 への 1 往復）で引く
import { asc, eq, isNull } from 'drizzle-orm';
import { authorize } from '../authz';
import type { AppContext } from '../context';
import { invitation, project, projectTeam, team } from '../db/schema';
import {
	invitationProjectsQuery,
	invitationTeamsQuery,
	pendingInvitationsQuery,
	toPendingInvitations
} from './invitations';
import { usersQuery } from './users';

export async function getUserAdminRows(ctx: AppContext) {
	authorize(ctx.actor, 'user:manage');
	const { db } = ctx;
	const pendingIds = db
		.select({ id: invitation.id })
		.from(invitation)
		.where(isNull(invitation.acceptedAt));
	const [users, invitations, invitationProjects, invitationTeams, projects, teams, teamProjects] =
		await ctx.readBatch([
			usersQuery(db),
			pendingInvitationsQuery(db),
			invitationProjectsQuery(db, pendingIds),
			invitationTeamsQuery(db, pendingIds),
			// 招待で選べるプロジェクト（アーカイブしたものは除く）とチーム
			db.select().from(project).where(isNull(project.archivedAt)).orderBy(asc(project.name)),
			db.select({ id: team.id, name: team.name }).from(team).orderBy(asc(team.name)),
			// どのチームがどのプロジェクトに入っているか（招待で選ぶとき、入るプロジェクトを見せる）
			db
				.select({ teamId: projectTeam.teamId, key: project.key })
				.from(projectTeam)
				.innerJoin(project, eq(project.id, projectTeam.projectId))
				.where(isNull(project.archivedAt))
				.orderBy(asc(project.key))
		]);
	return {
		users,
		invitations: toPendingInvitations(invitations, invitationProjects, invitationTeams),
		projects,
		teams: teams.map((t) => ({
			...t,
			projectKeys: teamProjects.filter((tp) => tp.teamId === t.id).map((tp) => tp.key)
		}))
	};
}
