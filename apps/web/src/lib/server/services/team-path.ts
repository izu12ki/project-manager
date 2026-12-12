import { sql, type SQL } from 'drizzle-orm';
import { projectMember, projectTeam, teamMember } from '../db/schema';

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
