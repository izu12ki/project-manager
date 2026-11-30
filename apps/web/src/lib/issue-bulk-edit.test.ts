import { describe, expect, it } from 'vitest';
import { runBulkEdit, selectionScope, type BulkEditChunkResult } from './issue-bulk-edit';

const range = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, i) => from + i);
const ok = async (chunk: number[]): Promise<BulkEditChunkResult> => ({ done: chunk, skipped: [] });

describe('selectionScope', () => {
	it('selectionScope はページと並び順を無視する', () => {
		expect(selectionScope('?status=all&page=2&sort=due&order=asc')).toBe(
			selectionScope('?status=all')
		);
		expect(selectionScope('?b=1&a=2')).toBe(selectionScope('?a=2&b=1'));
		expect(selectionScope('?status=all')).not.toBe(selectionScope('?status=all&q=x'));
	});
});

describe('runBulkEdit', () => {
	it('25 件ずつ順に送り、結果を集める', async () => {
		const sent: number[][] = [];
		const progress: [number, number][] = [];
		const out = await runBulkEdit(
			range(1, 60),
			async (chunk) => {
				sent.push(chunk);
				return {
					done: chunk.filter((n) => n !== 30),
					skipped: chunk.includes(30) ? [{ number: 30, message: '削除されています' }] : []
				};
			},
			{ onProgress: (done, total) => progress.push([done, total]) }
		);
		expect(sent.map((c) => c.length)).toEqual([25, 25, 10]);
		expect(sent.flat()).toEqual(range(1, 60));
		expect(progress).toEqual([
			[25, 60],
			[50, 60],
			[60, 60]
		]);
		expect(out).toEqual({
			done: range(1, 60).filter((n) => n !== 30),
			skipped: [{ number: 30, message: '削除されています' }],
			remaining: []
		});
	});

	it('送信で失敗したら、その束から後を remaining に残す', async () => {
		let calls = 0;
		const boom = new Error('network');
		const out = await runBulkEdit(range(1, 60), async (chunk) => {
			if (++calls === 2) throw boom;
			return ok(chunk);
		});
		expect(out.done).toEqual(range(1, 25));
		expect(out.remaining).toEqual(range(26, 60));
		expect(out.error).toBe(boom);
	});

	it('中止したら次の束を送らない', async () => {
		const controller = new AbortController();
		const sent: number[][] = [];
		const out = await runBulkEdit(
			range(1, 60),
			async (chunk) => {
				sent.push(chunk);
				controller.abort();
				return ok(chunk);
			},
			{ signal: controller.signal }
		);
		expect(sent).toHaveLength(1);
		expect(out.done).toEqual(range(1, 25));
		expect(out.remaining).toEqual(range(26, 60));
		expect(out.error).toBeUndefined();
	});
});
