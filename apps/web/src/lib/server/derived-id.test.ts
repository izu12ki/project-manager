import { describe, expect, it } from 'vitest';
import { derivedId } from './derived-id';

describe('derivedId', () => {
	it('同じ入力なら同じ UUID の形の値', async () => {
		const a = await derivedId('bulk-notification', 'op', 'user');
		expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(await derivedId('bulk-notification', 'op', 'user')).toBe(a);
	});

	it('区切りが違えば別の値', async () => {
		expect(await derivedId('ab', 'c')).not.toBe(await derivedId('a', 'bc'));
	});
});
