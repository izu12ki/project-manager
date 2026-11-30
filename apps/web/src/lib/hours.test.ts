import { describe, expect, it } from 'vitest';
import { parseHours } from './hours';

describe('parseHours', () => {
	it('整数・小数 2 桁まで・先頭の点を数にする', () => {
		expect(parseHours('3')).toBe(3);
		expect(parseHours('2.5')).toBe(2.5);
		expect(parseHours('2.50')).toBe(2.5);
		expect(parseHours('.25')).toBe(0.25);
		expect(parseHours(' 1.5 ')).toBe(1.5);
		expect(parseHours('0')).toBe(0);
	});

	it('0.29・1.15・9999.99 を受け付ける（浮動小数の誤差で落とさない）', () => {
		expect(parseHours('0.29')).toBe(0.29);
		expect(parseHours(String(1.15))).toBe(1.15);
		expect(parseHours('9999.99')).toBe(9999.99);
	});

	it('空・範囲外・小数 3 桁以上・単位付き・カンマは null', () => {
		for (const s of ['', '10000', '1.234', '3h', '1,5', '1.', 'abc']) {
			expect(parseHours(s)).toBeNull();
		}
	});

	it('指数・負・全角・空白だけは null', () => {
		for (const s of ['1e2', String(1e21), 'NaN', '-0.5', '１２', '  ']) {
			expect(parseHours(s)).toBeNull();
		}
	});
});
