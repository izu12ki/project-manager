import { describe, expect, it } from 'vitest';
import { readEnv } from './env';

const ok = {
	BETTER_AUTH_SECRET: 'x'.repeat(32),
	BETTER_AUTH_URL: 'http://localhost:5173'
};

describe('readEnv', () => {
	it('MAIL_PROVIDER の既定値は console', () => {
		expect(readEnv(ok).MAIL_PROVIDER).toBe('console');
	});
	it('MAIL_PROVIDER に cloudflare を指定できる', () => {
		expect(readEnv({ ...ok, MAIL_PROVIDER: 'cloudflare' }).MAIL_PROVIDER).toBe('cloudflare');
	});
	it('必須値が無いと、名前が分かるエラーを投げる', () => {
		expect(() => readEnv({ ...ok, BETTER_AUTH_SECRET: undefined })).toThrow('BETTER_AUTH_SECRET');
	});
	it('BETTER_AUTH_URL 末尾のスラッシュは取り除く', () => {
		expect(readEnv({ ...ok, BETTER_AUTH_URL: 'https://pm.example.com//' }).BETTER_AUTH_URL).toBe(
			'https://pm.example.com'
		);
	});
	it('SLACK_BOT_TOKEN は任意', () => {
		expect(readEnv({ ...ok, SLACK_BOT_TOKEN: 'xoxb-1' }).SLACK_BOT_TOKEN).toBe('xoxb-1');
		expect(readEnv(ok).SLACK_BOT_TOKEN).toBeUndefined();
	});
	it('NOTIFICATION_RETENTION_DAYS は未設定なら 30', () => {
		expect(readEnv(ok).NOTIFICATION_RETENTION_DAYS).toBe(30);
	});
	it('NOTIFICATION_RETENTION_DAYS は数字の文字列と数値を受け付け、0 は消さない設定', () => {
		expect(readEnv({ ...ok, NOTIFICATION_RETENTION_DAYS: '7' }).NOTIFICATION_RETENTION_DAYS).toBe(
			7
		);
		expect(readEnv({ ...ok, NOTIFICATION_RETENTION_DAYS: 7 }).NOTIFICATION_RETENTION_DAYS).toBe(7);
		expect(readEnv({ ...ok, NOTIFICATION_RETENTION_DAYS: '0' }).NOTIFICATION_RETENTION_DAYS).toBe(
			0
		);
	});
	it('NOTIFICATION_RETENTION_DAYS が整数でなければ名前の分かるエラー', () => {
		for (const bad of ['', '-1', '1.5', 'abc', -1]) {
			expect(() => readEnv({ ...ok, NOTIFICATION_RETENTION_DAYS: bad })).toThrow(
				'NOTIFICATION_RETENTION_DAYS'
			);
		}
	});
});
