// チームの表示に使う純粋な関数。ブラウザとサーバーの両方で使う（$lib/server を import しない）。
import type { ROLE_LABEL } from '#lib/labels.ts';

type Role = keyof typeof ROLE_LABEL;

/** プロジェクトの参加者ごとに、個人で追加したか・どのチーム経由か（チームは teams の並び順） */
export function memberSources(
	members: { id: string; direct: boolean }[],
	memberTeams: { userId: string; teamId: string }[],
	teams: { id: string; name: string }[]
): Map<string, { direct: boolean; teamNames: string[] }> {
	const teamsOf = new Map<string, Set<string>>();
	for (const { userId, teamId } of memberTeams) {
		const set = teamsOf.get(userId) ?? new Set<string>();
		set.add(teamId);
		teamsOf.set(userId, set);
	}
	return new Map(
		members.map((m) => {
			const ids = teamsOf.get(m.id);
			const teamNames = ids ? teams.filter((t) => ids.has(t.id)).map((t) => t.name) : [];
			return [m.id, { direct: m.direct, teamNames }];
		})
	);
}

/**
 * プロジェクトからチームを外したときに外れる人の名前。管理者（外れても全プロジェクトが見える）・個人で追加した人・
 * 別のチームでも入っている人は外れない
 */
export function leaversOfTeam(
	teamId: string,
	members: { id: string; name: string; role: Role; direct: boolean }[],
	memberTeams: { userId: string; teamId: string }[]
): string[] {
	const inTeam = new Set<string>();
	const elsewhere = new Set<string>();
	for (const mt of memberTeams) (mt.teamId === teamId ? inTeam : elsewhere).add(mt.userId);
	return members
		.filter((m) => m.role !== 'admin' && !m.direct && inTeam.has(m.id) && !elsewhere.has(m.id))
		.map((m) => m.name);
}
