import { and, count, desc, eq, isNull, ne } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import * as v from 'valibot';
import { authorize, authorizeHeavy, authorizeHeavyRole, canHeavy, type Actor } from '../authz';
import type { AppContext, BaseContext } from '../context';
import type { DB } from '../db';
import { apiKey, instanceSetting, user } from '../db/schema';
import { AppError } from '../errors';
import { API_KEY_REFUSED_MESSAGE } from '#lib/heavy-ops.ts';
import type { Limit } from '../ratelimit';
import { randomToken, sha256Hex } from '../tokens';
import { parse } from '../validation';
import { getHeavyOpsPolicy, INSTANCE_SETTING_ID, toHeavyOpsPolicy } from './instance-settings';

/** 人ごとのレート制限（key は `app:api-user:<userId>`）。キーを増やしても回数は増えない */
export const API_RATE_LIMIT: Limit = { windowMs: 60_000, max: 120 };

const TOKEN_PREFIX = 'pm_';
/** 一覧に出す先頭文字数（`pm_` + 4 文字） */
const PREFIX_LENGTH = 7;
/** 1 人が持てる有効な（無効化していない）キーの数。使い道ごとに分けられる程度にとどめる */
export const API_KEY_LIMIT = 10;
/** lastUsedAt を更新する最小間隔 */
const LAST_USED_INTERVAL_MS = 60_000;

const CreateInput = v.object({
	name: v.pipe(
		v.string(),
		v.trim(),
		v.minLength(1, 'キー名を入力してください'),
		v.maxLength(50, 'キー名は50文字以内で入力してください')
	)
});

export async function createApiKey(ctx: AppContext, input: unknown): Promise<{ token: string }> {
	// 閲覧者は設定を読む前に断る
	authorizeHeavyRole(ctx.actor, 'api');
	authorizeHeavy(ctx.actor, 'api', await getHeavyOpsPolicy(ctx));
	const data = parse(CreateInput, input);
	const [{ active }] = await ctx.db
		.select({ active: count() })
		.from(apiKey)
		.where(and(eq(apiKey.userId, ctx.actor.id), isNull(apiKey.revokedAt)));
	if (active >= API_KEY_LIMIT) {
		throw new AppError(
			'validation',
			`API キーは 1 人 ${API_KEY_LIMIT} 本までです。使っていないキーを無効化してください`
		);
	}
	const token = TOKEN_PREFIX + randomToken();
	await ctx.db.insert(apiKey).values({
		id: uuidv7(),
		userId: ctx.actor.id,
		name: data.name,
		tokenHash: await sha256Hex(token),
		prefix: token.slice(0, PREFIX_LENGTH)
	});
	return { token };
}

/** 管理者が API を絞っていても、自分のキーの一覧と無効化はできる（閲覧者だけ断る） */
export async function listApiKeys(ctx: AppContext) {
	authorize(ctx.actor, 'account:modify');
	// 読み取りの batch で送る（アカウント設定では、重い操作の設定と同じ往復にまとまる）
	const [rows] = await ctx.readBatch([
		ctx.db
			.select({
				id: apiKey.id,
				name: apiKey.name,
				prefix: apiKey.prefix,
				createdAt: apiKey.createdAt,
				lastUsedAt: apiKey.lastUsedAt
			})
			.from(apiKey)
			.where(and(eq(apiKey.userId, ctx.actor.id), isNull(apiKey.revokedAt)))
			.orderBy(desc(apiKey.createdAt), desc(apiKey.id))
	]);
	return rows;
}

export async function revokeApiKey(ctx: AppContext, id: string): Promise<void> {
	authorize(ctx.actor, 'account:modify');
	const rows = await ctx.db
		.update(apiKey)
		.set({ revokedAt: new Date() })
		.where(and(eq(apiKey.id, id), eq(apiKey.userId, ctx.actor.id), isNull(apiKey.revokedAt)))
		.returning({ id: apiKey.id });
	if (rows.length === 0) throw new AppError('not_found', 'APIキーが見つかりません');
}

/**
 * その人の有効なキーをすべて無効化する文。無効化・閲覧者への変更のとき、セッションの削除と同じ batch で流す。
 * 役割を戻しても、漏れたかもしれないキーが生き返らないようにする（管理者は他人のキーを個別に無効化できないため）
 */
export function revokeAllApiKeysQuery(db: DB, userId: string) {
	return db
		.update(apiKey)
		.set({ revokedAt: new Date() })
		.where(and(eq(apiKey.userId, userId), isNull(apiKey.revokedAt)));
}

/**
 * 生のトークン（`Bearer ` 除去済み）から持ち主の actor を引く。無効・無効化したキー、無効化された人、閲覧者は null。
 * 管理者が API を使えるロールを絞っていて、持ち主のロールが外れていれば forbidden（キーは消さない）。
 * 役割は毎回引くので、閲覧者に変えた人のキーはすぐ止まる
 */
export async function authenticateApiKey(
	base: BaseContext,
	token: string
): Promise<{ actor: Actor; apiKeyId: string } | null> {
	if (!token.startsWith(TOKEN_PREFIX)) return null;
	const [row] = await base.db
		.select({
			id: apiKey.id,
			lastUsedAt: apiKey.lastUsedAt,
			userId: user.id,
			name: user.name,
			email: user.email,
			role: user.role,
			// 重い操作の設定（行がなければ null。同じ問い合わせで読み、往復を増やさない）
			apiMinRole: instanceSetting.apiMinRole,
			exportMinRole: instanceSetting.exportMinRole,
			bulkEditMinRole: instanceSetting.bulkEditMinRole
		})
		.from(apiKey)
		.innerJoin(user, eq(user.id, apiKey.userId))
		.leftJoin(instanceSetting, eq(instanceSetting.id, INSTANCE_SETTING_ID))
		.where(
			and(
				eq(apiKey.tokenHash, await sha256Hex(token)),
				isNull(apiKey.revokedAt),
				isNull(user.disabledAt),
				ne(user.role, 'viewer')
			)
		);
	if (!row) return null;
	const actor: Actor = { id: row.userId, name: row.name, email: row.email, role: row.role };
	const policy = toHeavyOpsPolicy([row]);
	// 管理者が API を絞ったロールのキーは、消さずに止める（設定を戻せばまた使える）
	if (!canHeavy(actor, 'api', policy)) {
		throw new AppError('forbidden', API_KEY_REFUSED_MESSAGE);
	}
	const now = Date.now();
	if (!row.lastUsedAt || now - row.lastUsedAt.getTime() >= LAST_USED_INTERVAL_MS) {
		base.waitUntil(
			base.db
				.update(apiKey)
				.set({ lastUsedAt: new Date(now) })
				.where(eq(apiKey.id, row.id))
				.catch((e) => console.error('api key lastUsedAt update failed', e))
		);
	}
	return { actor, apiKeyId: row.id };
}
