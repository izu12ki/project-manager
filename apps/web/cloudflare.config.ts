import { bindings, defineConfig } from 'cf/config';

/**
 * アプリが読む環境変数（src/lib/server/env.ts）。本番ではシークレットとして登録する（cf workers secrets update）。
 * ローカル（vite dev・E2E・計測）では .dev.vars（モード名つきの .dev.vars.<mode> があればそちら）から読む。
 * ローカルで値が入るのは bindings.secret() と宣言したものだけなので、ローカルのモードでは全部を宣言する。
 * デプロイするモード（production と、検証用の free-check）では宣言しない。宣言したシークレットはデプロイに必須になり
 * （初回のデプロイは失敗し、メールや Slack を使わない場合も MAIL_API_KEY などを登録しないと出せない）、
 * 登録済みのシークレットは宣言しなくてもデプロイで消えない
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
 * ローカルの D1 の ID。cf d1 migrations apply --local などは UUID の ID でしか DB を指せない（名前は受け付けない）ので、
 * ローカルのモードでは固定の ID を付ける（scripts/d1.ts が使う）。デプロイするモードでは名前で結び付く
 */
export const LOCAL_D1_ID = '00000000-0000-4000-8000-000000000000';

/**
 * scripts/free-plan-check.sh が出す検証用の Worker（--mode free-check）。CPU 時間の上限を無料プランと同じ 10ms にして
 * E2E を流す。Worker・D1・R2 は本番と別の名前（必ず -free-check を含む）。
 * 無料プランのアカウントでは上限を設定できないので、FREE_CHECK_CPU_LIMIT=off で外す（無料プランの 10ms がそのまま効く）
 */
const FREE_CHECK = 'project-manager-free-check';

export default defineConfig(({ mode }) => {
	const freeCheck = mode === 'free-check';
	const local = mode !== 'production' && !freeCheck;
	return {
		worker: {
			name: freeCheck ? FREE_CHECK : 'tact',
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
			previewUrls: !freeCheck,
			observability: { enabled: true },
			...(freeCheck && process.env.FREE_CHECK_CPU_LIMIT !== 'off' ? { limits: { cpuMs: 10 } } : {}),
			env: {
				ASSETS: bindings.assets(),
				// DB。デプロイするモードでは ID を書かない（cf deploy が名前で D1 を探し、無ければ作る）。
				// テーブルは pnpm db:migrate:remote で作る（drizzle/ のマイグレーションを .d1-migrations/ に変換して適用する）
				DB: bindings.d1({
					name: freeCheck ? FREE_CHECK : 'project-manager',
					...(local ? { id: LOCAL_D1_ID } : {})
				}),
				// 添付ファイル。バケットは `cf r2 buckets create` で作る（無ければ cf deploy が作る）
				BUCKET: bindings.r2({ name: `${freeCheck ? FREE_CHECK : 'project-manager'}-attachments` }),
				// メール送信（Cloudflare Email Sending）。MAIL_PROVIDER=cloudflare のときだけ使う
				EMAIL: bindings.sendEmail(),
				...(local ? Object.fromEntries(SECRETS.map((n) => [n, bindings.secret()])) : {})
			}
		}
	};
});
