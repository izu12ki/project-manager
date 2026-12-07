import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DB } from '../db';
import { apiKey, user } from '../db/schema';
import { createTestBase, createTestDb, ctxOf, roundTrips, seedUser } from '../test-utils';
import { authenticateApiKey, createApiKey, listApiKeys, revokeApiKey } from './api-keys';
import { getHeavyOpsPolicy, updateHeavyOpsPolicy } from './instance-settings';

let db: DB;
let base: ReturnType<typeof createTestBase>;

beforeEach(async () => {
	db = await createTestDb();
	base = createTestBase(db);
});

describe('api keys', () => {
	it('作成したトークンで認証でき、持ち主が actor になる', async () => {
		const admin = await seedUser(db, 'admin');
		const { token } = await createApiKey(ctxOf(base, admin), { name: 'CLI' });
		expect(token).toMatch(/^pm_[A-Za-z0-9_-]{43}$/);
		const rows = await db.select().from(apiKey);
		expect(rows).toHaveLength(1);
		expect(JSON.stringify(rows)).not.toContain(token);
		const r = await authenticateApiKey(base, token);
		expect(r?.actor.id).toBe(admin.id);
		expect(r?.apiKeyId).toBe(rows[0].id);
		expect(await authenticateApiKey(base, 'pm_unknown')).toBeNull();
	});

	it('prefix はトークンの先頭 7 文字', async () => {
		const admin = await seedUser(db, 'admin');
		const { token } = await createApiKey(ctxOf(base, admin), { name: 'CLI' });
		const [k] = await listApiKeys(ctxOf(base, admin));
		expect(k.prefix).toBe(token.slice(0, 7));
	});

	it('無効化したキーは null を返す', async () => {
		const admin = await seedUser(db, 'admin');
		const ctx = ctxOf(base, admin);
		const { token } = await createApiKey(ctx, { name: 'CLI' });
		const [k] = await listApiKeys(ctx);
		await revokeApiKey(ctx, k.id);
		expect(await authenticateApiKey(base, token)).toBeNull();
		expect(await listApiKeys(ctx)).toHaveLength(0);
	});

	it('認証のたびに役割を確かめ、持ち主が閲覧者なら null（DB を直接変えた場合も）', async () => {
		const owner = await seedUser(db, 'member');
		const { token } = await createApiKey(ctxOf(base, owner), { name: 'CLI' });
		await db.update(user).set({ role: 'viewer' }).where(eq(user.id, owner.id));
		expect(await authenticateApiKey(base, token)).toBeNull();
	});

	it('持ち主が無効化されると null', async () => {
		const admin = await seedUser(db, 'admin');
		const { token } = await createApiKey(ctxOf(base, admin), { name: 'CLI' });
		await db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, admin.id));
		expect(await authenticateApiKey(base, token)).toBeNull();
	});

	it.each(['member', 'guest'] as const)('%s も作れて、キーは持ち主の役割で動く', async (role) => {
		const owner = await seedUser(db, role);
		const { token } = await createApiKey(ctxOf(base, owner), { name: 'CLI' });
		expect((await authenticateApiKey(base, token))?.actor).toMatchObject({
			id: owner.id,
			role
		});
	});

	it('閲覧者は createApiKey できない（forbidden）', async () => {
		const viewer = await seedUser(db, 'viewer');
		await expect(createApiKey(ctxOf(base, viewer), { name: 'CLI' })).rejects.toMatchObject({
			code: 'forbidden'
		});
	});

	it('管理者が API を管理者のみに絞ると、メンバーのキーは使えず（forbidden）、戻すと同じキーがまた使える', async () => {
		const admin = await seedUser(db, 'admin');
		const member = await seedUser(db, 'member');
		const { token } = await createApiKey(ctxOf(base, member), { name: 'CLI' });
		const adminToken = (await createApiKey(ctxOf(base, admin), { name: 'CLI' })).token;
		await updateHeavyOpsPolicy(ctxOf(base, admin), {
			api: 'admin',
			export: 'member',
			bulkEdit: 'guest'
		});
		await expect(authenticateApiKey(createTestBase(db), token)).rejects.toMatchObject({
			code: 'forbidden',
			message: '管理者が API キーの利用を限っています'
		});
		expect((await authenticateApiKey(createTestBase(db), adminToken))?.actor.id).toBe(admin.id);
		await updateHeavyOpsPolicy(ctxOf(base, admin), {
			api: 'guest',
			export: 'member',
			bulkEdit: 'guest'
		});
		expect((await authenticateApiKey(createTestBase(db), token))?.actor.id).toBe(member.id);
	});

	it('API を絞られた人は、キーを作れないが、一覧と無効化はできる', async () => {
		const admin = await seedUser(db, 'admin');
		const member = await seedUser(db, 'member');
		const ctx = ctxOf(base, member);
		await createApiKey(ctx, { name: 'CLI' });
		await updateHeavyOpsPolicy(ctxOf(base, admin), {
			api: 'admin',
			export: 'member',
			bulkEdit: 'guest'
		});
		const restricted = ctxOf(createTestBase(db), member);
		await expect(createApiKey(restricted, { name: 'again' })).rejects.toMatchObject({
			code: 'restricted'
		});
		const [k] = await listApiKeys(restricted);
		await revokeApiKey(restricted, k.id);
		expect(await listApiKeys(restricted)).toHaveLength(0);
	});

	it('キーの一覧と重い操作の設定は、同時に読めば D1 への 1 往復（アカウント設定の読み込み）', async () => {
		const member = await seedUser(db, 'member');
		const ctx = ctxOf(base, member);
		await createApiKey(ctx, { name: 'CLI' });
		const before = roundTrips(db);
		await Promise.all([listApiKeys(ctx), getHeavyOpsPolicy(ctx)]);
		expect(roundTrips(db) - before).toBe(1);
	});

	it('閲覧者はキーの一覧も見られない（forbidden）', async () => {
		const viewer = await seedUser(db, 'viewer');
		await expect(listApiKeys(ctxOf(base, viewer))).rejects.toMatchObject({ code: 'forbidden' });
	});

	it('有効なキーは 1 人 10 本まで。無効化すると、また作れる', async () => {
		const owner = await seedUser(db, 'member');
		const other = await seedUser(db, 'member', 'other');
		const ctx = ctxOf(base, owner);
		for (let i = 0; i < 10; i++) await createApiKey(ctx, { name: `k${i}` });
		await expect(createApiKey(ctx, { name: 'k10' })).rejects.toMatchObject({
			code: 'validation',
			message: 'API キーは 1 人 10 本までです。使っていないキーを無効化してください'
		});
		// 他の人の本数には数えない
		await createApiKey(ctxOf(base, other), { name: 'theirs' });
		const [newest] = await listApiKeys(ctx);
		await revokeApiKey(ctx, newest.id);
		await createApiKey(ctx, { name: 'k10' });
		expect(await listApiKeys(ctx)).toHaveLength(10);
	});

	it('名前は 1〜50 文字', async () => {
		const admin = await seedUser(db, 'admin');
		const ctx = ctxOf(base, admin);
		await expect(createApiKey(ctx, { name: ' ' })).rejects.toMatchObject({ code: 'validation' });
		await expect(createApiKey(ctx, { name: 'a'.repeat(51) })).rejects.toMatchObject({
			code: 'validation'
		});
	});

	it('他人のキーは revoke できない（not_found）', async () => {
		const a = await seedUser(db, 'admin', 'a');
		const b = await seedUser(db, 'admin', 'b');
		const { token } = await createApiKey(ctxOf(base, a), { name: 'CLI' });
		const [k] = await listApiKeys(ctxOf(base, a));
		await expect(revokeApiKey(ctxOf(base, b), k.id)).rejects.toMatchObject({
			code: 'not_found'
		});
		expect((await authenticateApiKey(base, token))?.actor.id).toBe(a.id);
		await expect(revokeApiKey(ctxOf(base, a), 'unknown')).rejects.toMatchObject({
			code: 'not_found'
		});
	});

	it('閲覧者は自分のキーも無効化できない（forbidden。閲覧者にした時点で失効している）', async () => {
		const owner = await seedUser(db, 'member');
		await createApiKey(ctxOf(base, owner), { name: 'CLI' });
		const [k] = await listApiKeys(ctxOf(base, owner));
		await db.update(user).set({ role: 'viewer' }).where(eq(user.id, owner.id));
		const asViewer = ctxOf(base, { ...owner, role: 'viewer' });
		await expect(revokeApiKey(asViewer, k.id)).rejects.toMatchObject({ code: 'forbidden' });
	});

	it('lastUsedAt は前回から 60 秒以上空いたときだけ更新する', async () => {
		const admin = await seedUser(db, 'admin');
		const { token } = await createApiKey(ctxOf(base, admin), { name: 'CLI' });
		await authenticateApiKey(base, token);
		await Promise.all(base.pending.splice(0));
		const [first] = await db.select().from(apiKey);
		expect(first.lastUsedAt).not.toBeNull();

		await authenticateApiKey(base, token);
		expect(base.pending).toHaveLength(0);

		const old = new Date(Date.now() - 61_000);
		await db.update(apiKey).set({ lastUsedAt: old });
		await authenticateApiKey(base, token);
		await Promise.all(base.pending.splice(0));
		const [again] = await db.select().from(apiKey);
		expect(again.lastUsedAt!.getTime()).toBeGreaterThan(old.getTime() + 60_000);
	});
});
