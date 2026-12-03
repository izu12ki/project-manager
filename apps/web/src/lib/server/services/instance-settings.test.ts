import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_HEAVY_OPS_POLICY } from '../authz';
import type { DB } from '../db';
import { instanceSetting } from '../db/schema';
import { createTestBase, createTestDb, ctxOf, seedUser } from '../test-utils';
import { getHeavyOpsPolicy, updateHeavyOpsPolicy } from './instance-settings';

let db: DB;
let base: ReturnType<typeof createTestBase>;

beforeEach(async () => {
	db = await createTestDb();
	base = createTestBase(db);
});

describe('heavy ops policy', () => {
	it('設定の行がなければ既定値（今までと同じ動作）', async () => {
		expect(await getHeavyOpsPolicy(base)).toEqual(DEFAULT_HEAVY_OPS_POLICY);
	});

	it('管理者が保存した値を読み直せる。何度保存しても行は 1 つ', async () => {
		const admin = await seedUser(db, 'admin');
		const ctx = ctxOf(base, admin);
		const policy = { api: 'member', export: 'admin', bulkEdit: 'member' } as const;
		expect(await updateHeavyOpsPolicy(ctx, policy)).toEqual(policy);
		expect(await getHeavyOpsPolicy(createTestBase(db))).toEqual(policy);
		await updateHeavyOpsPolicy(ctx, { ...policy, api: 'admin' });
		expect(await getHeavyOpsPolicy(createTestBase(db))).toEqual({ ...policy, api: 'admin' });
		expect(await db.select().from(instanceSetting)).toHaveLength(1);
	});

	it('管理者以外は保存できない', async () => {
		const member = await seedUser(db, 'member');
		await expect(
			updateHeavyOpsPolicy(ctxOf(base, member), DEFAULT_HEAVY_OPS_POLICY)
		).rejects.toMatchObject({ code: 'forbidden' });
		expect(await db.select().from(instanceSetting)).toHaveLength(0);
	});

	it('CSV 出力はゲストに広げられない（画面を経ずに送られても保存しない）', async () => {
		const admin = await seedUser(db, 'admin');
		await expect(
			updateHeavyOpsPolicy(ctxOf(base, admin), { api: 'guest', export: 'guest', bulkEdit: 'guest' })
		).rejects.toMatchObject({ code: 'validation' });
		await expect(
			updateHeavyOpsPolicy(ctxOf(base, admin), {
				api: 'everyone',
				export: 'admin',
				bulkEdit: 'guest'
			})
		).rejects.toMatchObject({ code: 'validation' });
		expect(await getHeavyOpsPolicy(createTestBase(db))).toEqual(DEFAULT_HEAVY_OPS_POLICY);
	});

	it('知らない値が入っていたら、その操作は既定値として読む', async () => {
		await db
			.insert(instanceSetting)
			.values({ id: 1, apiMinRole: 'nobody', exportMinRole: 'admin' });
		expect(await getHeavyOpsPolicy(base)).toEqual({ ...DEFAULT_HEAVY_OPS_POLICY, export: 'admin' });
	});
});
