// プロジェクトの設定画面（管理者だけ）に要る行を 1 回の batch（D1 への 1 往復）で引く。方式は project-access.ts の先頭を参照
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { authorize } from '../authz';
import type { AppContext } from '../context';
import { inList } from '../db/limits';
import { invitation, invitationProject, projectTeam, team, teamMember } from '../db/schema';
import {
	invitationProjectsQuery,
	pendingInvitationsQuery,
	toPendingInvitations
} from './invitations';
import { customFieldsQuery, toCustomFieldDef } from './custom-fields';
import { categoriesQuery, issueTypesQuery, milestonesQuery } from './issue-fields';
import { cachedByKey, checkProjectAccess, ofProject, projectAccessRead } from './project-access';
import { membersQuery } from './projects';
import { usersQuery } from './users';
import { webhooksQuery } from './webhooks';

export async function getProjectSettingsRows(ctx: AppContext, key: string) {
	authorize(ctx.actor, 'user:manage');
	const { db } = ctx;
	const of = ofProject(db, key);
	// このプロジェクトに参加する、受諾されていない招待の ID（参加プロジェクトの名前を引くのに使う）
	const pendingIds = db
		.select({ id: invitation.id })
		.from(invitation)
		.where(
			and(
				isNull(invitation.acceptedAt),
				inList(
					invitation.id,
					db
						.select({ id: invitationProject.invitationId })
						.from(invitationProject)
						.where(of(invitationProject.projectId))
				)
			)
		);
	const [
		access,
		members,
		users,
		invitations,
		invitationProjects,
		issueTypes,
		categories,
		milestones,
		customFields,
		webhooks,
		projectTeams,
		memberTeams,
		allTeams
	] = await ctx.readBatch([
		projectAccessRead(ctx, key),
		membersQuery(db, of),
		usersQuery(db),
		pendingInvitationsQuery(db, of),
		invitationProjectsQuery(db, pendingIds),
		// レイアウトも引く（同じ文は 1 回だけ送る。db/read-batch.ts）
		cachedByKey(issueTypesQuery)(db, key),
		cachedByKey(categoriesQuery)(db, key),
		cachedByKey(milestonesQuery)(db, key),
		cachedByKey(customFieldsQuery)(db, key),
		webhooksQuery(db, of),
		// このプロジェクトに入っているチームと人数、そのメンバーの組、選べるチームの全部
		db
			.select({
				id: team.id,
				name: team.name,
				memberCount: sql<number>`(select count(*) from ${teamMember} where ${teamMember.teamId} = ${team.id})`
			})
			.from(projectTeam)
			.innerJoin(team, eq(team.id, projectTeam.teamId))
			.where(of(projectTeam.projectId))
			.orderBy(asc(team.name)),
		db
			.select({ userId: teamMember.userId, teamId: teamMember.teamId })
			.from(projectTeam)
			.innerJoin(teamMember, eq(teamMember.teamId, projectTeam.teamId))
			.where(of(projectTeam.projectId)),
		db.select({ id: team.id, name: team.name }).from(team).orderBy(asc(team.name))
	]);
	return {
		project: checkProjectAccess(ctx, access),
		members,
		users,
		invitations: toPendingInvitations(invitations, invitationProjects),
		issueTypes,
		categories,
		milestones,
		customFields: customFields.map(toCustomFieldDef),
		webhooks,
		projectTeams,
		memberTeams,
		allTeams
	};
}
