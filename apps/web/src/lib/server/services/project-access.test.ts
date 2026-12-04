import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_HEAVY_OPS_POLICY, type Actor } from '../authz';
import type { DB } from '../db';
import {
	createTestBase,
	createTestDb,
	ctxOf,
	roundTrips,
	seedProject,
	seedUser
} from '../test-utils';
import { createIssueType, createStatus, listIssueTypesOf, listStatusesOf } from './issue-fields';
import { getProjectLayoutRows } from './project-access';
import { updateHeavyOpsPolicy } from './instance-settings';
import { requireProject } from './projects';

describe('getProjectLayoutRows', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, member: Actor, guest: Actor, outsider: Actor;
	const as = (a: Actor) => ctxOf(base, a);

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin', 'Admin');
		member = await seedUser(db, 'member', 'Member');
		guest = await seedUser(db, 'guest', 'Guest');
		outsider = await seedUser(db, 'member', 'Outsider');
		await seedProject(db, { key: 'ACME', members: [member, guest] });
		// 別のプロジェクトのステータス・種別が混ざらないこと
		await seedProject(db, { key: 'OTHER', members: [outsider] });
		await createStatus(as(admin), 'OTHER', { name: '別プロジェクトの状態', color: 'blue' });
		await createIssueType(as(admin), 'OTHER', { name: '別プロジェクトの種別', color: 'blue' });
		await createStatus(as(admin), 'ACME', { name: '確認待ち', color: 'teal' });
		await createIssueType(as(admin), 'ACME', { name: '問い合わせ', color: 'amber' });
	});

	it('returns the same rows as requireProject, listStatusesOf and listIssueTypesOf', async () => {
		for (const actor of [member, guest, admin]) {
			const p = await requireProject(as(actor), 'ACME');
			expect(await getProjectLayoutRows(as(actor), 'ACME')).toEqual({
				project: p,
				statuses: await listStatusesOf(db, p.id),
				issueTypes: await listIssueTypesOf(db, p.id),
				policy: DEFAULT_HEAVY_OPS_POLICY
			});
		}
	});

	it('hides projects the actor has not joined', async () => {
		await expect(getProjectLayoutRows(as(outsider), 'ACME')).rejects.toMatchObject({
			code: 'not_found'
		});
		await expect(getProjectLayoutRows(as(admin), 'NOPE')).rejects.toMatchObject({
			code: 'not_found'
		});
	});

	it('returns the heavy-operation policy the admin saved', async () => {
		const policy = { api: 'member', export: 'admin', bulkEdit: 'member' } as const;
		await updateHeavyOpsPolicy(as(admin), policy);
		expect((await getProjectLayoutRows(as(member), 'ACME')).policy).toEqual(policy);
	});

	it('reads everything in one round trip', async () => {
		const before = roundTrips(db);
		await getProjectLayoutRows(as(member), 'ACME');
		expect(roundTrips(db) - before).toBe(1);
	});
});
