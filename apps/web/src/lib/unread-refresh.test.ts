import { describe, expect, it } from 'vitest';
import { UNREAD_REFRESH_INTERVAL_MS, isUnreadStale } from './unread-refresh.ts';

describe('isUnreadStale', () => {
	it('1 分に満たなければ古くない', () => {
		expect(isUnreadStale(0, 59_999)).toBe(false);
		expect(isUnreadStale(1_000, 1_000)).toBe(false);
	});
	it('ちょうど 1 分で古いとする', () => {
		expect(isUnreadStale(0, 60_000)).toBe(true);
		expect(UNREAD_REFRESH_INTERVAL_MS).toBe(60_000);
	});
});
