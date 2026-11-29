// Webhook の署名・送信・結果の記録。送る中身（本文）は dispatch.ts と services/webhooks.ts が作る
import { eq } from 'drizzle-orm';
import type { DB } from '../db';
import { webhook } from '../db/schema';

/** 送り先の応答を待つ時間。Workers の waitUntil は最大 30 秒なので、それより十分短くする */
export const WEBHOOK_TIMEOUT_MS = 10_000;

export type DeliveryResult = { ok: true; status: number } | { ok: false; error: string };

const encoder = new TextEncoder();

/** 本文の文字列そのものの HMAC-SHA256（鍵はシークレット）。`sha256=<16 進>` の形で返す */
export async function signBody(secret: string, body: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
	return `sha256=${Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * 1 本の webhook に 1 回送る。例外は投げない。
 * リダイレクトは追わず（追うとそのぶんサブリクエストが増える）、3xx も成功とする
 * （Google Apps Script のウェブアプリは doPost を実行した後に 302 を返す）
 */
export async function deliver(
	fetchFn: typeof fetch,
	target: { url: string; secret: string },
	msg: { event: string; id: string; body: string }
): Promise<DeliveryResult> {
	try {
		const res = await fetchFn(target.url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json; charset=utf-8',
				'User-Agent': 'project-manager-webhook',
				'X-PM-Event': msg.event,
				'X-PM-Delivery': msg.id,
				'X-PM-Signature-256': await signBody(target.secret, msg.body)
			},
			body: msg.body,
			redirect: 'manual',
			signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS)
		});
		// 本文は読まない（読まないと接続が残ることがあるので捨てる）
		await res.body?.cancel();
		return res.status >= 200 && res.status < 400
			? { ok: true, status: res.status }
			: { ok: false, error: `HTTP ${res.status}` };
	} catch (e) {
		if (e instanceof DOMException && e.name === 'TimeoutError')
			return { ok: false, error: `タイムアウト（${WEBHOOK_TIMEOUT_MS / 1000} 秒）` };
		return { ok: false, error: '接続できませんでした' };
	}
}

/** 最後の失敗を残す。成功したら前回の失敗だけを消す（成功が続く間は書き込まない） */
export async function recordResult(
	db: DB,
	hook: { id: string; lastError: string | null },
	result: DeliveryResult
): Promise<void> {
	if (result.ok && hook.lastError === null) return;
	await db
		.update(webhook)
		.set(
			result.ok
				? { lastError: null, lastErrorAt: null }
				: { lastError: result.error, lastErrorAt: new Date() }
		)
		.where(eq(webhook.id, hook.id));
}
