import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { projectAssignable } from '../db/schema';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import { getProjectDetail } from './api-views';
import { assignableUsersRead, toAssignable } from './assignable-cache';
import { getIssueDetailRows } from './issue-detail';
import { getIssueListRows, getNewIssueRows } from './issue-list';
import { createIssue, listTimeline, toListFilters } from './issues';
import { ofProject } from './project-access';
import { assignableUsersQuery } from './projects';

describe('担当者の候補の読み取り', () => {
	let db: DB;
	let admin: Actor, m1: Actor, m2: Actor;
	let acmeId: string;
	// cachedRead の文は batch でだけ使える
	const read = async (key: string) => {
		const [rows] = await db.batch([assignableUsersRead(db, key)]);
		return toAssignable(rows);
	};
	/** 元の表から読んだ候補 */
	const live = async (key: string) =>
		(await assignableUsersQuery(db, ofProject(db, key))).map(({ id, name }) => ({ id, name }));

	beforeEach(async () => {
		db = await createTestDb();
		admin = await seedUser(db, 'admin', 'admin');
		m1 = await seedUser(db, 'member', 'm1');
		m2 = await seedUser(db, 'member', 'm2');
		({ id: acmeId } = await seedProject(db, { key: 'ACME', members: [m1, m2] }));
	});

	it('候補の表の行を読む', async () => {
		expect(await read('ACME')).toEqual(await live('ACME'));
		expect((await read('ACME')).map((u) => u.id)).toEqual([admin.id, m1.id, m2.id]);
	});

	it('候補の表を読む（元の表を読まない）', async () => {
		await db
			.update(projectAssignable)
			.set({ users: '[{"id":"x","name":"from-cache"}]' })
			.where(eq(projectAssignable.projectId, acmeId));
		expect(await read('ACME')).toEqual([{ id: 'x', name: 'from-cache' }]);
	});

	it('行がなければ元の表から作る', async () => {
		await db.delete(projectAssignable).where(eq(projectAssignable.projectId, acmeId));
		expect(await read('ACME')).toEqual(await live('ACME'));
		expect((await read('ACME')).map((u) => u.name)).toEqual(['admin', 'm1', 'm2']);
	});

	it('プロジェクトがなければ空', async () => {
		expect(await read('NONE')).toEqual([]);
	});

	describe('画面の読み取りは候補の表を読む', () => {
		const cached = () => [{ id: m1.id, name: 'from-cache' }];
		const as = (actor: Actor) => ctxOf(createTestBase(db), actor);

		beforeEach(async () => {
			await createIssue(as(admin), 'ACME', {
				title: 'A',
				assigneeIds: [m1.id],
				startDate: '2026-10-06',
				dueDate: '2026-10-08'
			});
			await db
				.update(projectAssignable)
				.set({ users: JSON.stringify(cached()) })
				.where(eq(projectAssignable.projectId, acmeId));
		});

		it('課題の詳細', async () => {
			const rows = await getIssueDetailRows(as(admin), 'ACME', 1);
			expect(rows.assignees).toEqual([{ ...cached()[0], disabled: false }]);
		});

		it('課題一覧', async () => {
			const rows = await getIssueListRows(as(admin), 'ACME', toListFilters({}), {
				key: 'number',
				order: 'desc'
			});
			expect(rows.assignees).toEqual(cached());
		});

		it('起票の画面', async () => {
			expect((await getNewIssueRows(as(admin), 'ACME')).assignable).toEqual(cached());
		});

		it('タイムライン', async () => {
			const t = await listTimeline(as(admin), 'ACME');
			expect(t.assignees).toEqual(cached());
			expect(t.scheduled[0].assignees.map((u) => u.name)).toEqual(['from-cache']);
		});

		it('REST API のプロジェクトの詳細', async () => {
			expect((await getProjectDetail(as(admin), 'ACME')).members).toEqual(cached());
		});
	});
});
