import * as v from 'valibot';

const EnvSchema = v.object({
	BETTER_AUTH_SECRET: v.pipe(v.string(), v.minLength(32)),
	BETTER_AUTH_URL: v.pipe(
		v.string(),
		v.url(),
		v.transform((s) => s.replace(/\/+$/, ''))
	),
	MAIL_PROVIDER: v.optional(v.picklist(['cloudflare', 'smtp2go', 'resend', 'console']), 'console'),
	MAIL_API_KEY: v.optional(v.string()),
	SLACK_BOT_TOKEN: v.optional(v.string()),
	MAIL_FROM: v.optional(v.string()),
	// 作ってから何日より前の通知を消すか。0 は消さない。cloudflare.config.ts の bindings.json() では数値でも書ける
	NOTIFICATION_RETENTION_DAYS: v.optional(
		v.union([
			v.pipe(
				v.string(),
				v.regex(/^\d+$/),
				v.transform((s) => Number(s))
			),
			v.pipe(v.number(), v.integer(), v.minValue(0))
		]),
		30
	)
});

export type AppEnv = v.InferOutput<typeof EnvSchema>;

export function readEnv(raw: unknown): AppEnv {
	const r = v.safeParse(EnvSchema, raw);
	if (r.success) return r.output;
	const names = r.issues.map((i) => v.getDotPath(i)).join(', ');
	throw new Error(`Invalid environment variables: ${names}. See .dev.vars.example / docs.`);
}
