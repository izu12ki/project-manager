import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DB } from '../db';
import { project, user, webhook } from '../db/schema';
import { createTestDb, roundTrips } from '../test-utils';
import { deliver, recordResult, signBody, type DeliveryResult } from './send';

const target = { url: 'https://hooks.example.com/a', secret: 's' };
const msg = { event: 'issue_updated', id: 'd1', body: '{"a":1}' };

/** fetch の代わりに、受けた Request を残して決めた応答を返す */
function fakeFetch(respond: () => Promise<Response>) {
	const calls: Request[] = [];
	const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
		calls.push(new Request(input, init));
		return respond();
	}) as typeof fetch;
	return { fn, calls };
}

describe('signBody', () => {
	it('署名は本文の HMAC-SHA256', async () => {
		expect(await signBody('secret', 'hello')).toBe(
			'sha256=88aab3ede8d3adf94d26ab90d3bafd4a2083070c3bcce9c014ee04a443847c0b'
		);
	});
});

describe('deliver', () => {
	it('ヘッダと本文をそのまま送る', async () => {
		let init: RequestInit | undefined;
		const fn = (async (_input: RequestInfo | URL, i?: RequestInit) => {
			init = i;
			return new Response('ok', { status: 200 });
		}) as typeof fetch;
		const result = await deliver(fn, target, msg);
		expect(result).toEqual({ ok: true, status: 200 });
		expect(init?.method).toBe('POST');
		expect(init?.redirect).toBe('manual');
		expect(init?.signal).toBeInstanceOf(AbortSignal);
		expect(init?.body).toBe('{"a":1}');
		const headers = new Headers(init?.headers);
		expect(headers.get('content-type')).toBe('application/json; charset=utf-8');
		expect(headers.get('user-agent')).toBe('project-manager-webhook');
		expect(headers.get('x-pm-event')).toBe('issue_updated');
		expect(headers.get('x-pm-delivery')).toBe('d1');
		expect(headers.get('x-pm-signature-256')).toBe(await signBody('s', '{"a":1}'));
	});

	it('302 は成功でリダイレクトを追わない', async () => {
		const { fn, calls } = fakeFetch(
			async () =>
				new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example.com/' } })
		);
		expect(await deliver(fn, target, msg)).toEqual({ ok: true, status: 302 });
		expect(calls).toHaveLength(1);
	});

	it('500 は失敗', async () => {
		const { fn } = fakeFetch(async () => new Response('x', { status: 500 }));
		expect(await deliver(fn, target, msg)).toEqual({ ok: false, error: 'HTTP 500' });
	});

	it('タイムアウト', async () => {
		const { fn } = fakeFetch(async () => {
			throw new DOMException('timed out', 'TimeoutError');
		});
		expect(await deliver(fn, target, msg)).toEqual({ ok: false, error: 'タイムアウト（10 秒）' });
	});

	it('接続できない', async () => {
		const { fn } = fakeFetch(async () => {
			throw new TypeError('fetch failed');
		});
		expect(await deliver(fn, target, msg)).toEqual({ ok: false, error: '接続できませんでした' });
	});
});

describe('recordResult', () => {
	let db: DB;
	beforeEach(async () => {
		db = await createTestDb();
		await db.insert(user).values({ id: 'u1', name: 'A', email: 'a@example.com', role: 'admin' });
		await db.insert(project).values({ id: 'p1', key: 'ACME', name: 'Acme' });
		await db.insert(webhook).values({
			id: 'w1',
			projectId: 'p1',
			name: '受け口',
			url: target.url,
			secret: 's',
			events: ['created'],
			createdBy: 'u1'
		});
	});
	const row = async () => (await db.select().from(webhook).where(eq(webhook.id, 'w1')))[0];
	const failed: DeliveryResult = { ok: false, error: 'HTTP 500' };
	const succeeded: DeliveryResult = { ok: true, status: 200 };

	it('失敗を書く', async () => {
		await recordResult(db, { id: 'w1', lastError: null }, failed);
		const w = await row();
		expect(w.lastError).toBe('HTTP 500');
		expect(w.lastErrorAt).toBeInstanceOf(Date);
	});

	it('成功で消す', async () => {
		await recordResult(db, { id: 'w1', lastError: null }, failed);
		await recordResult(db, { id: 'w1', lastError: 'HTTP 500' }, succeeded);
		const w = await row();
		expect(w.lastError).toBeNull();
		expect(w.lastErrorAt).toBeNull();
	});

	it('成功が続くときは書かない', async () => {
		const before = roundTrips(db);
		await recordResult(db, { id: 'w1', lastError: null }, succeeded);
		expect(roundTrips(db)).toBe(before);
	});
});
