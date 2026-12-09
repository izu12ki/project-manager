import type { Client, InArgs } from '@libsql/client';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { issue, projectMember, user } from '../db/schema';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import { addComment } from './comments';
import { assignableAmongQuery, idsFromJson, participantIdsSql } from './involved-users';
import { createIssue } from './issues';
import { byProjectId, ofProject } from './project-access';

describe('関わる人のうちの担当者候補', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, member: Actor, guest: Actor, other: Actor, idle: Actor;
	let projectId: string;
	const as = (a: Actor) => ctxOf(base, a);

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin');
		member = await seedUser(db, 'member');
		guest = await seedUser(db, 'guest');
		other = await seedUser(db, 'member', 'other');
		idle = await seedUser(db, 'member', 'idle');
		({ id: projectId } = await seedProject(db, {
			key: 'ACME',
			members: [member, guest, other, idle]
		}));
	});

	it('ID の配列の候補のうち、有効な参加者と参加していない管理者だけを返す', async () => {
		const outsider = await seedUser(db, 'member', 'outsider');
		const disabled = await seedUser(db, 'member', 'disabled');
		await seedProject(db, { key: 'OTHER', members: [outsider] });
		await db.insert(projectMember).values({ projectId, userId: disabled.id });
		await db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, disabled.id));
		const json = JSON.stringify([admin.id, member.id, outsider.id, disabled.id, 'missing']);
		const rows = await assignableAmongQuery(db, byProjectId(projectId), [idsFromJson(json)]);
		expect(rows.map((r) => r.id).sort()).toEqual([admin.id, member.id].sort());
	});

	it('課題の報告者・担当者・コメントした人を候補にする', async () => {
		await createIssue(as(guest), 'ACME', { title: 'A', assigneeIds: [other.id] });
		await addComment(as(member), 'ACME', 1, { body: 'こんにちは' });
		const [{ id: issueId }] = await db.select({ id: issue.id }).from(issue);
		const rows = await assignableAmongQuery(db, byProjectId(projectId), [
			participantIdsSql(issueId)
		]);
		const ids = rows.map((r) => r.id).sort();
		expect(ids).toEqual([guest.id, other.id, member.id].sort());
		expect(ids).not.toContain(idle.id);
	});

	it('ユーザー・参加・課題・コメントの表を走査しない', async () => {
		await createIssue(as(guest), 'ACME', { title: 'A', assigneeIds: [other.id] });
		const of = ofProject(db, 'ACME');
		const issueIdQuery = db
			.select({ id: issue.id })
			.from(issue)
			.where(and(of(issue.projectId), eq(issue.number, 1)));
		const { sql: text, params } = assignableAmongQuery(db, of, [
			idsFromJson('["a"]'),
			participantIdsSql(issueIdQuery)
		]).toSQL();
		const client = (db as unknown as { $client: Client }).$client;
		const r = await client.execute({ sql: `EXPLAIN QUERY PLAN ${text}`, args: params as InArgs });
		const plan = r.rows.map((row) => String(row.detail));
		// json_each（仮想表）だけを走査する。ほかは主キーか索引で引く
		expect(plan.filter((l) => l.startsWith('SCAN') && !l.includes('VIRTUAL TABLE'))).toEqual([]);
	});
});
