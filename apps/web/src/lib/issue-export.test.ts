import { describe, expect, it } from 'vitest';
import type { ExportComment, ExportIssue } from '#lib/backlog-csv-export.ts';
import {
	collectExport,
	collectIds,
	commentBatches,
	EXPORT_COMMENT_PAGE,
	EXPORT_ID_PAGE,
	EXPORT_ISSUE_CHUNK,
	EXPORT_MAX_ISSUES,
	ExportListChangedError,
	overLimitMessage,
	type ExportFetchers
} from '#lib/issue-export.ts';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `i${i}`);

function fakeIssue(id: string, commentCount = 0): ExportIssue {
	return {
		id,
		number: Number(id.slice(1)) + 1,
		title: id,
		description: '',
		typeId: null,
		typeName: null,
		categories: [],
		status: 'todo',
		statusName: '未着手',
		priority: 'none',
		resolution: null,
		milestoneId: null,
		milestoneName: null,
		assignees: [],
		reporterId: 'u',
		reporterName: 'U',
		parentNumber: null,
		startDate: null,
		dueDate: null,
		estimatedHours: null,
		actualHours: null,
		createdAt: new Date(0),
		updatedAt: new Date(0),
		attachmentCount: 0,
		commentCount,
		customValues: {}
	};
}

/** 課題 ID ごとのコメント数を持つ偽のサーバー。呼ばれた引数を記録する */
function fakeServer(counts: Record<string, number> = {}, missing: string[] = []) {
	const issueCalls: string[][] = [];
	const commentCalls: [string[], number][] = [];
	const all = new Map(
		Object.entries(counts).map(([id, n]) => [
			id,
			Array.from({ length: n }, (_, k): ExportComment => ({
				issueId: id,
				authorName: 'A',
				body: `${id}-${k}`,
				createdAt: new Date(k)
			}))
		])
	);
	const fetchers: ExportFetchers = {
		async issues(chunk) {
			issueCalls.push(chunk);
			// サーバーは順番を約束しない（逆順で返す）
			return chunk
				.filter((id) => !missing.includes(id))
				.map((id) => fakeIssue(id, counts[id] ?? 0))
				.reverse();
		},
		async comments(batch, offset) {
			commentCalls.push([batch, offset]);
			const flat = batch.flatMap((id) => all.get(id) ?? []);
			return flat.slice(offset, offset + EXPORT_COMMENT_PAGE);
		}
	};
	return { fetchers, issueCalls, commentCalls };
}

describe('定数', () => {
	it('設計書の値', () => {
		// 1 回の応答の CPU 時間を手元で 5ms ほどに収める量（課題 3,000 件・本文 1,000 字・コメント 200 字で計測）
		expect([EXPORT_MAX_ISSUES, EXPORT_ID_PAGE, EXPORT_ISSUE_CHUNK, EXPORT_COMMENT_PAGE]).toEqual([
			10_000, 500, 25, 150
		]);
	});
});

describe('commentBatches', () => {
	it('コメントを max 件以下に束ねる', () => {
		expect(
			commentBatches(
				[
					{ id: 'a', commentCount: 200 },
					{ id: 'b', commentCount: 200 },
					{ id: 'c', commentCount: 100 },
					{ id: 'd', commentCount: 1 }
				],
				500
			)
		).toEqual([['a', 'b', 'c'], ['d']]);
	});

	it('max の既定は 1 回に取るコメントの数', () => {
		expect(
			commentBatches([
				{ id: 'a', commentCount: 100 },
				{ id: 'b', commentCount: 50 },
				{ id: 'c', commentCount: 1 }
			])
		).toEqual([['a', 'b'], ['c']]);
	});

	it('コメントのない課題は入れず、max を超える課題は 1 件で 1 束', () => {
		expect(
			commentBatches(
				[
					{ id: 'z', commentCount: 0 },
					{ id: 'b', commentCount: 300 },
					{ id: 'c', commentCount: 300 },
					{ id: 'd', commentCount: 600 },
					{ id: 'e', commentCount: 100 }
				],
				500
			)
		).toEqual([['b'], ['c'], ['d'], ['e']]);
	});
});

describe('collectExport', () => {
	it('課題は 25 件ずつ ID の順に取る', async () => {
		const s = fakeServer();
		const r = await collectExport(ids(60), s.fetchers);
		expect(s.issueCalls.map((c) => c.length)).toEqual([25, 25, 10]);
		expect(s.issueCalls.flat()).toEqual(ids(60));
		expect(r.issues.map((i) => i.id)).toEqual(ids(60));
		expect(s.commentCalls).toEqual([]);
	});

	it('返ってこなかった課題は飛ばす', async () => {
		const s = fakeServer({}, ['i7']);
		const progress: [number, number][] = [];
		const r = await collectExport(ids(60), s.fetchers, {
			onProgress: (done, total) => progress.push([done, total])
		});
		expect(r.issues).toHaveLength(59);
		expect(r.issues.map((i) => i.id)).not.toContain('i7');
		expect(progress.at(-1)).toEqual([60, 60]);
	});

	it('コメントは 150 件ずつ最後まで取る', async () => {
		const s = fakeServer({ i1: 400, i2: 3 });
		const r = await collectExport(ids(3), s.fetchers);
		expect(s.commentCalls).toEqual([
			[['i1'], 0],
			[['i1'], 150],
			[['i1'], 300],
			[['i2'], 0]
		]);
		const c = r.comments.get('i1') ?? [];
		expect(c).toHaveLength(400);
		expect(c[0].body).toBe('i1-0');
		expect(c.at(-1)?.body).toBe('i1-399');
		expect(r.comments.get('i2')).toHaveLength(3);
		expect(r.comments.has('i0')).toBe(false);
	});

	it('少ないコメントの課題はまとめて 1 回で取る', async () => {
		const s = fakeServer({ i0: 2, i1: 3, i2: 1 });
		const r = await collectExport(ids(3), s.fetchers);
		expect(s.commentCalls).toEqual([[['i0', 'i1', 'i2'], 0]]);
		expect(r.comments.get('i1')?.map((c) => c.body)).toEqual(['i1-0', 'i1-1', 'i1-2']);
	});

	it('進み具合は課題の束ごと', async () => {
		const s = fakeServer();
		const progress: [number, number][] = [];
		await collectExport(ids(60), s.fetchers, {
			onProgress: (done, total) => progress.push([done, total])
		});
		expect(progress).toEqual([
			[25, 60],
			[50, 60],
			[60, 60]
		]);
	});

	it('最後の取得の途中で中止しても AbortError で終わる', async () => {
		const s = fakeServer();
		const controller = new AbortController();
		const issues = s.fetchers.issues;
		s.fetchers.issues = async (chunk) => {
			const r = await issues(chunk);
			if (s.issueCalls.length === 3) controller.abort();
			return r;
		};
		await expect(
			collectExport(ids(60), s.fetchers, { signal: controller.signal })
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(s.issueCalls).toHaveLength(3);
	});

	it('中止したら次を取らない', async () => {
		const s = fakeServer();
		const controller = new AbortController();
		const issues = s.fetchers.issues;
		s.fetchers.issues = async (chunk) => {
			const r = await issues(chunk);
			controller.abort();
			return r;
		};
		await expect(
			collectExport(ids(60), s.fetchers, { signal: controller.signal })
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(s.issueCalls).toHaveLength(1);
	});
});

/** list() の今の中身を offset から EXPORT_ID_PAGE 件返す偽のサーバー。呼ばれた offset を記録する */
function idServer(list: () => string[]) {
	const calls: number[] = [];
	const fetchPage = async (offset: number) => {
		calls.push(offset);
		const now = list();
		return {
			ids: now.slice(offset, offset + EXPORT_ID_PAGE),
			more: offset + EXPORT_ID_PAGE < now.length
		};
	};
	return { calls, fetchPage };
}

describe('collectIds', () => {
	it('ID は 500 件ずつ、境目の 1 件を重ねて取る', async () => {
		const all = ids(1200);
		const s = idServer(() => all);
		const r = await collectIds(s.fetchPage);
		expect(s.calls).toEqual([0, 499, 998]);
		expect(r).toEqual(all);
	});

	it('取っている間に一覧がずれたら最初から取り直す', async () => {
		const all = ids(1200);
		let list = all;
		const s = idServer(() => list);
		const fetchPage = async (offset: number) => {
			const page = await s.fetchPage(offset);
			// 1 ページ目を取った直後に、先頭へ課題が 1 件増える（既定の並びで起票されたとき）
			if (s.calls.length === 1) list = ['new', ...all];
			return page;
		};
		const r = await collectIds(fetchPage);
		expect(s.calls).toEqual([0, 499, 0, 499, 998]);
		expect(r).toEqual(['new', ...all]);
	});

	it('ずれが続くときは止める', async () => {
		let n = 0;
		const s = idServer(() => [...ids(n++), ...ids(1200)]);
		await expect(collectIds(s.fetchPage)).rejects.toThrow(ExportListChangedError);
		await expect(collectIds(s.fetchPage)).rejects.toThrow(
			'出力中に課題の一覧が変わりました。もう一度お試しください'
		);
	});

	it('重複した ID は最初のものだけ残す', async () => {
		const r = await collectIds(async () => ({ ids: ['a', 'b', 'a'], more: false }));
		expect(r).toEqual(['a', 'b']);
	});

	it('中止したら次を取らない', async () => {
		const controller = new AbortController();
		const calls: number[] = [];
		await expect(
			collectIds(
				async (offset) => {
					calls.push(offset);
					controller.abort();
					return { ids: ids(EXPORT_ID_PAGE), more: true };
				},
				{ signal: controller.signal }
			)
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(calls).toEqual([0]);
	});
});

describe('overLimitMessage', () => {
	it('上限の数を桁区切りで入れる', () => {
		expect(overLimitMessage(EXPORT_MAX_ISSUES)).toBe(
			'10,000 件を超えています。絞り込んでから出力してください'
		);
	});
});
