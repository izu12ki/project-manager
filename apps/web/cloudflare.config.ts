import { bindings, defineConfig } from 'cf/config';

/**
 * アプリが読む環境変数（src/lib/server/env.ts）。本番ではシークレットとして登録する（cf workers secrets update）。
 * 手元（vite dev・E2E・計測）では .dev.vars（モード名つきの .dev.vars.<mode> があればそちら）から読む。
 * 手元で値が入るのは、ここで bindings.secret() と宣言したものだけなので、本番以外のモードでは全部を宣言する。
 * 本番（production）では宣言しない。宣言したシークレットはデプロイに必須になり（初回のデプロイは失敗し、
 * メールや Slack を使わない人は MAIL_API_KEY なども登録しないと出せない）、登録済みのシークレットは宣言しなくても残る
 */
const SECRETS = [
	'BETTER_AUTH_SECRET',
	'BETTER_AUTH_URL',
	'MAIL_PROVIDER',
	'MAIL_API_KEY',
	'MAIL_FROM',
	'SLACK_BOT_TOKEN',
	'NOTIFICATION_RETENTION_DAYS'
] as const;

/**
 * 手元（本番以外のモード）の D1 の ID。cf d1 migrations apply --local などは UUID の ID でしか DB を指せない
 * （名前は受け付けない）ので、手元では固定の ID を付ける。本番は名前で結び付く
 */
export const LOCAL_D1_ID = '00000000-0000-4000-8000-000000000000';

export default defineConfig(({ mode }) => ({
	worker: {
		name: 'tact',
		compatibilityDate: '2026-10-09',
		compatibilityFlags: ['nodejs_compat'],
		// entrypoint は adapter-cloudflare がビルド時に設定する。
		// 画面は静的な枠（adapter が書き出す index.html）。ブラウザで直接開いたとき（Sec-Fetch-Mode: navigate）は、
		// 該当する静的ファイルが無ければ Cloudflare が枠を返し、Worker を起動しない。それ以外（__data.json・画面の関数・
		// API・ファイル）は今までどおり Worker に届く。
		// runWorkerFirst は使わない。URL の一覧を指定すると上の判定が効かなくなり、一覧にない URL はすべて枠になる
		// （__data.json や画面の関数にも枠が返り、画面のフォームの POST は 405 になる）
		assets: { notFoundHandling: 'single-page-application' },
		workersDev: true,
		previewUrls: true,
		observability: { enabled: true },
		env: {
			ASSETS: bindings.assets(),
			// DB。ID は書かない（cf deploy が名前で D1 を探し、無ければ作る）。
			// テーブルは pnpm db:migrate:remote で作る（drizzle/ のマイグレーションを .d1-migrations/ に変換して適用する）
			DB: bindings.d1({
				name: 'project-manager',
				...(mode === 'production' ? {} : { id: LOCAL_D1_ID })
			}),
			// 添付ファイル。バケットは `cf r2 buckets create` で作る（無ければ cf deploy が作る）
			BUCKET: bindings.r2({ name: 'project-manager-attachments' }),
			// メール送信（Cloudflare Email Sending）。MAIL_PROVIDER=cloudflare のときだけ使う
			EMAIL: bindings.sendEmail(),
			...(mode === 'production' ? {} : Object.fromEntries(SECRETS.map((n) => [n, bindings.secret()])))
		}
	}
}));
