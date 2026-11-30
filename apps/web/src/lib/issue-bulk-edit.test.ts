import { describe, expect, it } from 'vitest';
import {
	nextPhase,
	pickAllInto,
	runBulkEdit,
	selectionScope,
	type BulkEditChunkResult
} from './issue-bulk-edit';

const range = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, i) => from + i);
const ok = async (chunk: number[]): Promise<BulkEditChunkResult> => ({ done: chunk, skipped: [] });
const at = (path: string, search: string) => ({ pathname: path, search });

describe('selectionScope', () => {
	it('selectionScope はページと並び順を無視する', () => {
		expect(selectionScope(at('/projects/A', '?status=all&page=2&sort=due&order=asc'))).toBe(
			selectionScope(at('/projects/A', '?status=all'))
		);
		expect(selectionScope(at('/projects/A', '?b=1&a=2'))).toBe(
			selectionScope(at('/projects/A', '?a=2&b=1'))
		);
		expect(selectionScope(at('/projects/A', '?status=all'))).not.toBe(
			selectionScope(at('/projects/A', '?status=all&q=x'))
		);
	});

	it('別のプロジェクトに移ったら範囲が変わる（番号はプロジェクトごと）', () => {
		expect(selectionScope(at('/projects/A', ''))).not.toBe(selectionScope(at('/projects/B', '')));
	});
});

describe('pickAllInto', () => {
	it('番号を取っている間に範囲が変わったら、選択を変えない', async () => {
		const selected = new Set([7]);
		let scope = 'a';
		await pickAllInto(
			selected,
			async () => {
				scope = 'b';
				return [1, 2, 3];
			},
			() => scope
		);
		expect([...selected]).toEqual([7]);
	});

	it('範囲が同じなら、取った番号で置き換える', async () => {
		const selected = new Set([7]);
		await pickAllInto(
			selected,
			async () => [1, 2, 3],
			() => 'a'
		);
		expect([...selected]).toEqual([1, 2, 3]);
	});
});

describe('nextPhase', () => {
	const outcome = (o: Partial<Parameters<typeof nextPhase>[0]>) => ({
		done: [],
		skipped: [],
		remaining: [],
		...o
	});
	it('最後まで送れたら finished', () => {
		expect(nextPhase(outcome({ done: [1] }), 1)).toBe('finished');
	});
	it('1 件も書く前にサーバーが入力を断ったら（4xx）、入力に戻す（何も書かれていない）', () => {
		const error = { status: 400, body: { message: 'このユーザーは担当者にできません' } };
		expect(nextPhase(outcome({ remaining: [1, 2], error }), 0)).toBe('edit');
	});
	it('通信が切れた・サーバーが落ちたときは、最初の束でも stopped（同じ操作 ID で続きから）', () => {
		expect(nextPhase(outcome({ remaining: [1, 2], error: new TypeError('fetch failed') }), 0)).toBe(
			'stopped'
		);
		expect(nextPhase(outcome({ remaining: [1, 2], error: { status: 500 } }), 0)).toBe('stopped');
	});
	it('途中まで書けて止まったら stopped', () => {
		expect(nextPhase(outcome({ done: [1], remaining: [2] }), 1)).toBe('stopped');
		expect(nextPhase(outcome({ remaining: [2], error: { status: 400 } }), 25)).toBe('stopped');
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
