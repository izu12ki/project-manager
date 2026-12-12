import { describe, expect, it } from 'vitest';
import { leaversOfTeam, memberSources } from './teams';

const teams = [
	{ id: 't1', name: '開発' },
	{ id: 't2', name: '営業' }
];

describe('memberSources', () => {
	it('個人で追加した印と、入っているチームの名前（チームの並び順）を人ごとに返す', () => {
		const members = [
			{ id: 'a', direct: true },
			{ id: 'b', direct: false },
			{ id: 'c', direct: false },
			{ id: 'd', direct: true }
		];
		const memberTeams = [
			{ userId: 'b', teamId: 't2' },
			{ userId: 'b', teamId: 't1' },
			{ userId: 'c', teamId: 't1' },
			{ userId: 'd', teamId: 't2' },
			{ userId: 'x', teamId: 't1' } // 参加者でない人は出さない
		];
		expect(memberSources(members, memberTeams, teams)).toEqual(
			new Map([
				['a', { direct: true, teamNames: [] }],
				['b', { direct: false, teamNames: ['開発', '営業'] }],
				['c', { direct: false, teamNames: ['開発'] }],
				['d', { direct: true, teamNames: ['営業'] }]
			])
		);
	});
});

describe('leaversOfTeam', () => {
	const m = (id: string, role: 'admin' | 'member', direct: boolean) => ({
		id,
		name: `name-${id}`,
		role,
		direct
	});
	it('管理者・個人で追加した人・別のチームでもいる人を除く', () => {
		const members = [
			m('a', 'member', false), // 外れる
			m('b', 'member', true), // 個人で追加
			m('c', 'member', false), // 別のチームでもいる
			m('d', 'admin', false), // 管理者
			m('e', 'member', false), // 外れる
			m('f', 'member', false) // このチームにいない
		];
		const memberTeams = [
			{ userId: 'a', teamId: 't1' },
			{ userId: 'b', teamId: 't1' },
			{ userId: 'c', teamId: 't1' },
			{ userId: 'c', teamId: 't2' },
			{ userId: 'd', teamId: 't1' },
			{ userId: 'e', teamId: 't1' },
			{ userId: 'f', teamId: 't2' }
		];
		expect(leaversOfTeam('t1', members, memberTeams)).toEqual(['name-a', 'name-e']);
		expect(leaversOfTeam('t2', members, memberTeams)).toEqual(['name-f']);
	});
});
