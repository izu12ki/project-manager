import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { webhook } from '../db/schema';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import { byProjectId } from './project-access';
import {
	WEBHOOK_LIMIT,
	createWebhook,
	deleteWebhook,
	regenerateWebhookSecret,
	testWebhook,
	updateWebhook,
	webhooksQuery
} from './webhooks';

describe('webhooks', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, member: Actor;
	let acme: { id: string; key: string };
	let posts: { headers: Headers; body: Record<string, unknown> }[];
	let status: number;
	const as = (a: Actor) => ctxOf(base, a);
	const input = (over: Record<string, unknown> = {}) => ({
		name: '受け口',
		url: 'https://hooks.example.com/a',
		events: ['created', 'updated', 'commented', 'deleted'],
		...over
	});
	const list = () => webhooksQuery(db, byProjectId(acme.id));

	beforeEach(async () => {
		db = await createTestDb();
		posts = [];
		status = 200;
		base = createTestBase(db, {
			fetch: async (_input, init) => {
				posts.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
				return new Response('ok', { status });
			}
		});
		admin = await seedUser(db, 'admin');
		member = await seedUser(db, 'member');
		acme = await seedProject(db, { key: 'ACME', members: [member] });
	});

	it('作ると secret が付き、一覧に出る', async () => {
		await createWebhook(as(admin), 'ACME', input());
		const rows = await list();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			name: '受け口',
			url: 'https://hooks.example.com/a',
			events: ['created', 'updated', 'commented', 'deleted'],
			lastError: null,
			lastErrorAt: null
		});
		expect(rows[0].secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
	});

	it('管理者以外は作れない', async () => {
		await expect(createWebhook(as(member), 'ACME', input())).rejects.toMatchObject({
			code: 'forbidden'
		});
		expect(await list()).toEqual([]);
	});

	it('5 本まで', async () => {
		for (let i = 0; i < WEBHOOK_LIMIT; i++)
			await createWebhook(as(admin), 'ACME', input({ name: `受け口 ${i}` }));
		const err = await createWebhook(as(admin), 'ACME', input()).catch((e) => e);
		expect(err).toMatchObject({ code: 'validation' });
		expect(err.message).toContain('5 本まで');
		expect(await list()).toHaveLength(5);
	});

	it.each([
		['https://hooks.example.com/x', true],
		['http://localhost:8787/hook', true],
		['http://127.0.0.1:9000/', true],
		['http://hooks.example.com/x', false],
		['ftp://example.com/', false],
		['not a url', false]
	])('URL %s', async (url, ok) => {
		const p = createWebhook(as(admin), 'ACME', input({ url }));
		if (ok) await expect(p).resolves.toBeUndefined();
		else await expect(p).rejects.toMatchObject({ code: 'validation' });
	});

	it('2,000 字を超える URL は作れない', async () => {
		const url = `https://hooks.example.com/${'a'.repeat(2000)}`;
		await expect(createWebhook(as(admin), 'ACME', input({ url }))).rejects.toMatchObject({
			code: 'validation'
		});
	});

	it('名前は必須で 50 字まで', async () => {
		await expect(createWebhook(as(admin), 'ACME', input({ name: ' ' }))).rejects.toMatchObject({
			code: 'validation'
		});
		await expect(
			createWebhook(as(admin), 'ACME', input({ name: 'a'.repeat(51) }))
		).rejects.toMatchObject({ code: 'validation' });
	});

	it('出来事は 1 つ以上', async () => {
		const err = await createWebhook(as(admin), 'ACME', input({ events: [] })).catch((e) => e);
		expect(err).toMatchObject({ code: 'validation' });
		expect(err.message).toBe('送る出来事を 1 つ以上選んでください');
		await expect(
			createWebhook(as(admin), 'ACME', input({ events: ['created', 'unknown'] }))
		).rejects.toMatchObject({ code: 'validation' });
	});

	it('編集では secret が変わらない', async () => {
		await createWebhook(as(admin), 'ACME', input());
		const [before] = await list();
		await updateWebhook(
			as(admin),
			'ACME',
			before.id,
			input({ name: '別名', url: 'https://hooks.example.com/b', events: ['commented'] })
		);
		const [after] = await list();
		expect(after).toMatchObject({
			name: '別名',
			url: 'https://hooks.example.com/b',
			events: ['commented'],
			secret: before.secret
		});
	});

	it('secret を作り直せる', async () => {
		await createWebhook(as(admin), 'ACME', input());
		const [before] = await list();
		await regenerateWebhookSecret(as(admin), 'ACME', before.id);
		const [after] = await list();
		expect(after.secret).not.toBe(before.secret);
		expect(after.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
	});

	it('削除できる', async () => {
		await createWebhook(as(admin), 'ACME', input());
		const [w] = await list();
		await deleteWebhook(as(admin), 'ACME', w.id);
		expect(await list()).toEqual([]);
	});

	it('ほかのプロジェクトの webhook は編集・削除できない', async () => {
		await seedProject(db, { key: 'BETA' });
		await createWebhook(as(admin), 'BETA', input());
		const [w] = await db.select().from(webhook);
		await expect(updateWebhook(as(admin), 'ACME', w.id, input())).rejects.toMatchObject({
			code: 'not_found'
		});
		await expect(deleteWebhook(as(admin), 'ACME', w.id)).rejects.toMatchObject({
			code: 'not_found'
		});
		await expect(regenerateWebhookSecret(as(admin), 'ACME', w.id)).rejects.toMatchObject({
			code: 'not_found'
		});
		await expect(testWebhook(as(admin), 'ACME', w.id)).rejects.toMatchObject({
			code: 'not_found'
		});
		expect(await db.select().from(webhook)).toHaveLength(1);
	});

	it('テスト送信は ping を送り、結果を返して記録する', async () => {
		await createWebhook(as(admin), 'ACME', input({ events: ['commented'] }));
		const [w] = await list();

		expect(await testWebhook(as(admin), 'ACME', w.id)).toEqual({ ok: true, status: 200 });
		expect(posts).toHaveLength(1);
		expect(posts[0].headers.get('x-pm-event')).toBe('ping');
		expect(posts[0].body).toMatchObject({
			event: 'ping',
			project: { key: 'ACME' },
			actor: { id: admin.id }
		});
		expect(posts[0].body).not.toHaveProperty('issue');

		status = 500;
		expect(await testWebhook(as(admin), 'ACME', w.id)).toEqual({ ok: false, error: 'HTTP 500' });
		const [row] = await db.select().from(webhook).where(eq(webhook.id, w.id));
		expect(row.lastError).toBe('HTTP 500');

		status = 200;
		await testWebhook(as(admin), 'ACME', w.id);
		expect((await list())[0].lastError).toBeNull();
	});

	it('管理者以外はテスト送信できない', async () => {
		await createWebhook(as(admin), 'ACME', input());
		const [w] = await list();
		await expect(testWebhook(as(member), 'ACME', w.id)).rejects.toMatchObject({
			code: 'forbidden'
		});
		expect(posts).toEqual([]);
	});

	it('アーカイブしたプロジェクトでは作れない', async () => {
		await seedProject(db, { key: 'OLD', archived: true });
		await expect(createWebhook(as(admin), 'OLD', input())).rejects.toMatchObject({
			code: 'conflict'
		});
	});
});
