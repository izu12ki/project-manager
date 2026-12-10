import { drizzleAdapter } from '@better-auth/drizzle-adapter/relations-v2';
// minimal は Kysely を含まない（DB は drizzleAdapter 経由なので不要）。Worker のバンドルと起動時間が減る
import { betterAuth } from 'better-auth/minimal';
import type { sveltekitCookies } from 'better-auth/svelte-kit';
import type { DB } from './db';
import { account, rateLimit, session, user, verification } from './db/schema';
import type { AppEnv } from './env';
import type { Mailer } from './mailer';
import { resetPasswordMail } from './mailer/templates';
import { hashPasswordKey, verifyPasswordKey } from './password';

// メールのリンクは画面（/reset-password）へ直接向ける。better-auth の
// /api/auth/reset-password/<token> を経由すると、静的シェルへ切り替えた後はブラウザの遷移が
// Worker に届かない。トークンの持ち主は画面の load が調べる。
// （better-auth のそのエンドポイントは API としては残るが、メールからは使わない）
export function resetPasswordUrl(baseUrl: string, token: string): string {
	return `${baseUrl.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(token)}`;
}

export function createAuth(
	env: Pick<AppEnv, 'BETTER_AUTH_SECRET' | 'BETTER_AUTH_URL'>,
	db: DB,
	opts: {
		mailer: Mailer;
		waitUntil: (p: Promise<unknown>) => void;
		plugins?: ReturnType<typeof sveltekitCookies>[];
	}
) {
	return betterAuth({
		baseURL: env.BETTER_AUTH_URL,
		secret: env.BETTER_AUTH_SECRET,
		trustedOrigins: [env.BETTER_AUTH_URL],
		database: drizzleAdapter(db, {
			provider: 'sqlite',
			schema: { user, session, account, verification, rateLimit }
		}),
		emailAndPassword: {
			enabled: true,
			disableSignUp: true,
			// 受け取るのはブラウザで作った鍵（16 進 64 文字）。生のパスワードの長さはブラウザで確かめる
			minPasswordLength: 64,
			maxPasswordLength: 64,
			password: { hash: hashPasswordKey, verify: verifyPasswordKey },
			revokeSessionsOnPasswordReset: true,
			resetPasswordTokenExpiresIn: 3600,
			sendResetPassword: async ({ user: u, token }) => {
				opts.waitUntil(
					opts.mailer
						.send({
							to: u.email,
							...resetPasswordMail({ url: resetPasswordUrl(env.BETTER_AUTH_URL, token) })
						})
						.catch((e) => console.error('reset password mail failed', e))
				);
			}
		},
		session: {
			// 署名付き Cookie でセッションを検証し、リクエスト毎の DB 参照を省く。
			// 無効化・ロール変更・ログアウト時の反映は、閲覧では最大 maxAge 遅れる
			// （書き込みは hooks.server.ts で DB を見て確かめる。session-cookie.ts）。
			cookieCache: { enabled: true, maxAge: 5 * 60 }
		},
		user: {
			additionalFields: {
				role: {
					type: ['admin', 'member', 'guest', 'viewer'],
					required: true,
					input: false,
					defaultValue: 'member'
				},
				disabledAt: { type: 'date', required: false, input: false }
			}
		},
		rateLimit: {
			enabled: true,
			storage: 'database',
			window: 60,
			max: 100,
			customRules: {
				'/sign-in/email': { window: 60, max: 5 },
				'/request-password-reset': { window: 300, max: 3 }
			}
		},
		advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
		plugins: opts.plugins ?? []
	});
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * パスワード再設定のトークンの持ち主のメールアドレス。無効・期限切れ・使用済みなら null。
 * 再設定の画面では、新しいパスワードの鍵を作るのにメールアドレス（ソルト）が要る。
 * better-auth の保存形式に合わせるため、表を直接読まずに internalAdapter を使う
 */
export async function resetPasswordEmail(auth: Auth, token: string): Promise<string | null> {
	const ctx = await auth.$context;
	const v = await ctx.internalAdapter.findVerificationValue(`reset-password:${token}`);
	if (!v || v.expiresAt < new Date()) return null;
	const u = await ctx.internalAdapter.findUserById(v.value);
	return u?.email ?? null;
}
