import { describe, expect, it } from 'vitest';
import type { ExportComment, ExportIssue } from '#lib/backlog-csv-export.ts';
import {
	collectExport,
	commentBatches,
	EXPORT_COMMENT_PAGE,
	EXPORT_ISSUE_CHUNK,
	EXPORT_MAX_ISSUES,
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
		createdAt: new Date(0),
		updatedAt: new Date(0),
		attachmentCount: 0,
		commentCount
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
		expect([EXPORT_MAX_ISSUES, EXPORT_ISSUE_CHUNK, EXPORT_COMMENT_PAGE]).toEqual([
			10_000, 100, 500
		]);
	});
});

describe('commentBatches', () => {
	it('コメントを 500 件以下に束ねる', () => {
		expect(
			commentBatches([
				{ id: 'a', commentCount: 200 },
				{ id: 'b', commentCount: 200 },
				{ id: 'c', commentCount: 100 },
				{ id: 'd', commentCount: 1 }
			])
		).toEqual([['a', 'b', 'c'], ['d']]);
	});

	it('コメントのない課題は入れず、500 件を超える課題は 1 件で 1 束', () => {
		expect(
			commentBatches([
				{ id: 'z', commentCount: 0 },
				{ id: 'b', commentCount: 300 },
				{ id: 'c', commentCount: 300 },
				{ id: 'd', commentCount: 600 },
				{ id: 'e', commentCount: 100 }
			])
		).toEqual([['b'], ['c'], ['d'], ['e']]);
	});
});

describe('collectExport', () => {
	it('課題は 100 件ずつ ID の順に取る', async () => {
		const s = fakeServer();
		const r = await collectExport(ids(250), s.fetchers);
		expect(s.issueCalls.map((c) => c.length)).toEqual([100, 100, 50]);
		expect(s.issueCalls.flat()).toEqual(ids(250));
		expect(r.issues.map((i) => i.id)).toEqual(ids(250));
		expect(s.commentCalls).toEqual([]);
	});

	it('返ってこなかった課題は飛ばす', async () => {
		const s = fakeServer({}, ['i7']);
		const progress: [number, number][] = [];
		const r = await collectExport(ids(250), s.fetchers, {
			onProgress: (done, total) => progress.push([done, total])
		});
		expect(r.issues).toHaveLength(249);
		expect(r.issues.map((i) => i.id)).not.toContain('i7');
		expect(progress.at(-1)).toEqual([250, 250]);
	});

	it('コメントは 500 件ずつ最後まで取る', async () => {
		const s = fakeServer({ i1: 1200, i2: 3 });
		const r = await collectExport(ids(3), s.fetchers);
		expect(s.commentCalls).toEqual([
			[['i1'], 0],
			[['i1'], 500],
			[['i1'], 1000],
			[['i2'], 0]
		]);
		const c = r.comments.get('i1') ?? [];
		expect(c).toHaveLength(1200);
		expect(c[0].body).toBe('i1-0');
		expect(c.at(-1)?.body).toBe('i1-1199');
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
		await collectExport(ids(250), s.fetchers, {
			onProgress: (done, total) => progress.push([done, total])
		});
		expect(progress).toEqual([
			[100, 250],
			[200, 250],
			[250, 250]
		]);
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
			collectExport(ids(250), s.fetchers, { signal: controller.signal })
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(s.issueCalls).toHaveLength(1);
	});
});
