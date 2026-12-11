// project_member の行が消えたとき、そのプロジェクトの課題の担当から外れることを確かめる。
// project_member を作り直すマイグレーションでトリガーが消えると、ここが失敗する
import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../authz';
import { createIssue } from '../services/issues';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import type { DB } from '.';
import { issue, issueAssignee, project, projectMember } from './schema';

describe('project_member_unassign', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, m1: Actor, m2: Actor;
	let acme: { id: string };
	const as = (actor: Actor) => ctxOf(base, actor);

	async function assignees(key: string, number: number) {
		const [row] = await db
			.select({ ids: issue.assigneeIds, updatedAt: issue.updatedAt })
			.from(issue)
			.innerJoin(project, eq(project.id, issue.projectId))
			.where(and(eq(project.key, key), eq(issue.number, number)));
		return row;
	}

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin', 'admin');
		m1 = await seedUser(db, 'member', 'm1');
		m2 = await seedUser(db, 'member', 'm2');
		acme = await seedProject(db, { key: 'ACME', members: [m1, m2] });
		await seedProject(db, { key: 'BETA', members: [m1, m2] });
	});

	it('参加の行を消すと、そのプロジェクトの課題の担当から外れる', async () => {
		await createIssue(as(admin), 'ACME', { title: 'a', assigneeIds: [m1.id, m2.id] });
		await createIssue(as(admin), 'BETA', { title: 'b', assigneeIds: [m1.id] });
		const before = await assignees('ACME', 1);
		await new Promise((r) => setTimeout(r, 5));
		await db
			.delete(projectMember)
			.where(and(eq(projectMember.projectId, acme.id), eq(projectMember.userId, m1.id)));
		const after = await assignees('ACME', 1);
		expect(after.ids).toEqual([m2.id]);
		expect((await assignees('BETA', 1)).ids).toEqual([m1.id]);
		const rows = await db.select().from(issueAssignee).where(eq(issueAssignee.userId, m1.id));
		expect(rows.map((r) => r.issueId)).toHaveLength(1);
		expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
	});

	it('管理者の行を消しても担当は外れない', async () => {
		await db.insert(projectMember).values({ projectId: acme.id, userId: admin.id });
		await createIssue(as(admin), 'ACME', { title: 'a', assigneeIds: [admin.id] });
		await db
			.delete(projectMember)
			.where(and(eq(projectMember.projectId, acme.id), eq(projectMember.userId, admin.id)));
		expect((await assignees('ACME', 1)).ids).toEqual([admin.id]);
	});

	it('トリガーの UPDATE は担当の行から課題を主キーで引く（プロジェクトの全課題は読まない）', async () => {
		const [trigger] = await db.all<{ sql: string }>(
			sql.raw(
				"select sql from sqlite_master where type = 'trigger' and name = 'project_member_unassign'"
			)
		);
		// トリガー本体の UPDATE を取り出し、old.* をリテラルに置き換えて計画を見る
		const update = trigger.sql
			.slice(trigger.sql.indexOf('UPDATE'), trigger.sql.lastIndexOf('END'))
			.replaceAll('old.`user_id`', "'u'")
			.replaceAll('old.`project_id`', "'p'");
		const rows = await db.all<{ detail: string }>(sql.raw(`EXPLAIN QUERY PLAN ${update}`));
		const plan = rows.map((r) => r.detail).join('\n');
		expect(plan).toContain('issue_assignee');
		expect(plan).not.toContain('issue_timeline_idx');
		expect(plan).not.toMatch(/SCAN issue\b/);
	});
});
