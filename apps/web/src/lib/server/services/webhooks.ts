// プロジェクトの Webhook の管理（管理者だけ）。課題の出来事を送る処理は webhooks/dispatch.ts
import { and, asc, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import * as v from 'valibot';
import { authorize } from '../authz';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { WEBHOOK_EVENTS, webhook } from '../db/schema';
import { AppError } from '../errors';
import { randomToken } from '../tokens';
import { parse } from '../validation';
import { bodyBase } from '../webhooks/dispatch';
import type { WebhookBody } from '../webhooks/payload';
import { deliver, recordResult, type DeliveryResult } from '../webhooks/send';
import type { ProjectCond } from './project-access';
import { assertWritable, requireProject } from './projects';

/** 1 プロジェクトの上限。Workers Free の外部への呼び出し（1 リクエスト 50 回）を Slack の DM・通知メールと分け合うため */
export const WEBHOOK_LIMIT = 5;

const URL_MESSAGE = 'URL は https:// で始めてください（http:// は localhost だけ）';
/** http を許すホスト（手元の開発と E2E 用。本番の Workers からは届かない） */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

function isAllowedUrl(s: string): boolean {
	let u: URL;
	try {
		u = new URL(s);
	} catch {
		return false;
	}
	return u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname));
}

const WebhookInput = v.object({
	name: v.pipe(
		v.string(),
		v.trim(),
		v.minLength(1, '名前を入力してください'),
		v.maxLength(50, '名前は50文字以内で入力してください')
	),
	url: v.pipe(
		v.string(),
		v.trim(),
		v.minLength(1, 'URL を入力してください'),
		v.maxLength(2000, 'URL は2000文字以内で入力してください'),
		v.check(isAllowedUrl, URL_MESSAGE)
	),
	events: v.pipe(
		v.array(v.picklist(WEBHOOK_EVENTS, '送る出来事を選び直してください')),
		v.minLength(1, '送る出来事を 1 つ以上選んでください'),
		v.transform((events) => WEBHOOK_EVENTS.filter((e) => events.includes(e)))
	)
});

/** 設定画面の一覧（作った順）。batch にも入れられる */
export function webhooksQuery(db: DB, of: ProjectCond) {
	return db
		.select({
			id: webhook.id,
			name: webhook.name,
			url: webhook.url,
			events: webhook.events,
			secret: webhook.secret,
			lastError: webhook.lastError,
			lastErrorAt: webhook.lastErrorAt
		})
		.from(webhook)
		.where(of(webhook.projectId))
		.orderBy(asc(webhook.createdAt), asc(webhook.id));
}

async function manage(ctx: AppContext, key: string) {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	assertWritable(p);
	return p;
}

async function requireWebhook(ctx: AppContext, projectId: string, id: string) {
	const [w] = await ctx.db
		.select({
			id: webhook.id,
			url: webhook.url,
			secret: webhook.secret,
			lastError: webhook.lastError
		})
		.from(webhook)
		.where(and(eq(webhook.id, id), eq(webhook.projectId, projectId)));
	if (!w) throw new AppError('not_found', 'Webhook が見つかりません');
	return w;
}

export async function createWebhook(ctx: AppContext, key: string, input: unknown): Promise<void> {
	const p = await manage(ctx, key);
	const data = parse(WebhookInput, input);
	const rows = await ctx.db
		.select({ id: webhook.id })
		.from(webhook)
		.where(eq(webhook.projectId, p.id));
	if (rows.length >= WEBHOOK_LIMIT)
		throw new AppError('validation', `Webhook は 1 プロジェクトに ${WEBHOOK_LIMIT} 本までです`);
	await ctx.db.insert(webhook).values({
		id: uuidv7(),
		projectId: p.id,
		...data,
		secret: randomToken(),
		createdBy: ctx.actor.id
	});
}

/** 名前・URL・送る出来事を変える。secret は変えない */
export async function updateWebhook(
	ctx: AppContext,
	key: string,
	id: string,
	input: unknown
): Promise<void> {
	const p = await manage(ctx, key);
	await requireWebhook(ctx, p.id, id);
	const data = parse(WebhookInput, input);
	await ctx.db.update(webhook).set(data).where(eq(webhook.id, id));
}

export async function deleteWebhook(ctx: AppContext, key: string, id: string): Promise<void> {
	const p = await manage(ctx, key);
	await requireWebhook(ctx, p.id, id);
	await ctx.db.delete(webhook).where(eq(webhook.id, id));
}

export async function regenerateWebhookSecret(
	ctx: AppContext,
	key: string,
	id: string
): Promise<void> {
	const p = await manage(ctx, key);
	await requireWebhook(ctx, p.id, id);
	await ctx.db.update(webhook).set({ secret: randomToken() }).where(eq(webhook.id, id));
}

/** ping をその場で送り、結果を返す（最後の失敗の記録も更新する） */
export async function testWebhook(
	ctx: AppContext,
	key: string,
	id: string
): Promise<DeliveryResult> {
	const p = await manage(ctx, key);
	const w = await requireWebhook(ctx, p.id, id);
	const body: WebhookBody = { event: 'ping', ...bodyBase(ctx, p) };
	const result = await deliver(ctx.fetch, w, {
		event: body.event,
		id: body.id,
		body: JSON.stringify(body)
	});
	await recordResult(ctx.db, w, result);
	return result;
}
