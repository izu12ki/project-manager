import { describe, expect, it } from 'vitest';
import { BOARD_PAGE_SIZE, PROJECT_STATUS_MAX, canRaiseLimit } from './board-limits';

/** 既定以外のステータスのキー n 個の列を、読み込む数を増やした limits */
const raised = (n: number) =>
	Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, BOARD_PAGE_SIZE * 2]));

describe('canRaiseLimit', () => {
	it('既定のステータスの列はいつでも増やせる', () => {
		expect(canRaiseLimit(raised(PROJECT_STATUS_MAX), 'todo')).toBe(true);
		expect(canRaiseLimit(raised(PROJECT_STATUS_MAX), 'done')).toBe(true);
	});

	it('既定以外の列は、増やした列が PROJECT_STATUS_MAX 個に達したら、それ以外の列を増やせない', () => {
		expect(canRaiseLimit(raised(PROJECT_STATUS_MAX - 1), 'new')).toBe(true);
		expect(canRaiseLimit(raised(PROJECT_STATUS_MAX), 'new')).toBe(false);
		expect(canRaiseLimit(raised(PROJECT_STATUS_MAX), 's0')).toBe(true);
	});

	it('既定のステータスの列と、BOARD_PAGE_SIZE のままの列は数えない', () => {
		const limits = {
			...raised(PROJECT_STATUS_MAX - 1),
			todo: 100,
			in_progress: 100,
			x: BOARD_PAGE_SIZE
		};
		expect(canRaiseLimit(limits, 'new')).toBe(true);
	});
});
