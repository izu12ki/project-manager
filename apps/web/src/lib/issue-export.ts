// CSV 出力の取得の順番。ブラウザで使う（$lib/server を import しない）。
// 1 回のリクエストの CPU 時間を Workers の無料プランの 10ms に収めるため、ID の一覧を EXPORT_ID_PAGE 件ずつ取ってから、
// 課題は EXPORT_ISSUE_CHUNK 件ずつ、コメントは EXPORT_COMMENT_PAGE 件ずつ取る。
// 量は、手元の perf サーバー（課題 3,000 件・本文 1,000 字・コメント 200 字）で 1 回が 5ms ほどになるように決めた
// （本番は手元の 0.5〜1.4 倍。2026-11-29）
import type { ExportComment, ExportIssue } from './backlog-csv-export';

/** 1 回に出力できる課題の数 */
export const EXPORT_MAX_ISSUES = 10_000;
/** 1 回のリクエストで取る課題の ID の数 */
export const EXPORT_ID_PAGE = 500;
/** 1 回のリクエストで取る課題の数 */
export const EXPORT_ISSUE_CHUNK = 25;
/** 1 回のリクエストで取るコメントの数 */
export const EXPORT_COMMENT_PAGE = 150;

/** 上限を超えたときの文言（サーバーと、件数を先に確かめる画面で使う） */
export const overLimitMessage = (max: number) =>
	`${max.toLocaleString('en-US')} 件を超えています。絞り込んでから出力してください`;

/** ID の一覧を取っている間に一覧が変わり続けたとき（取り直しても揃わない） */
export class ExportListChangedError extends Error {
	constructor() {
		super('出力中に課題の一覧が変わりました。もう一度お試しください');
		this.name = 'ExportListChangedError';
	}
}

/** ID の一覧を取り直す回数の上限 */
const ID_ATTEMPTS = 3;

/**
 * ID の一覧を、続きがある間 EXPORT_ID_PAGE 件ずつ取る。サーバーは OFFSET で送るので、取っている間に課題が増えたり
 * 減ったりすると、ページの境目で同じ課題が 2 度出たり、課題が抜けたりする。そこで 2 ページ目からは前のページの最後の
 * 1 件と重ねて取り、重なりが前の最後と違えば（一覧がずれていれば）最初から取り直す。ID_ATTEMPTS 回揃わなければ
 * ExportListChangedError。同じ ID は最初のものだけ残す
 */
export async function collectIds(
	fetchPage: (offset: number) => Promise<{ ids: string[]; more: boolean }>,
	opts: { signal?: AbortSignal } = {}
): Promise<string[]> {
	attempts: for (let attempt = 0; attempt < ID_ATTEMPTS; attempt++) {
		const ids: string[] = [];
		for (;;) {
			opts.signal?.throwIfAborted();
			const overlap = ids.length > 0;
			const page = await fetchPage(overlap ? ids.length - 1 : 0);
			if (overlap && page.ids[0] !== ids.at(-1)) continue attempts;
			ids.push(...(overlap ? page.ids.slice(1) : page.ids));
			if (!page.more) return [...new Set(ids)];
		}
	}
	throw new ExportListChangedError();
}

/**
 * コメントのある課題を、並びの順に、コメントの合計が max 以下になるよう束ねる（max を超える課題は 1 件で 1 束）。
 * コメントのない課題は入れない
 */
export function commentBatches(
	issues: { id: string; commentCount: number }[],
	max = EXPORT_COMMENT_PAGE
): string[][] {
	const batches: string[][] = [];
	let current: string[] = [];
	let sum = 0;
	for (const { id, commentCount } of issues) {
		if (commentCount <= 0) continue;
		if (current.length > 0 && sum + commentCount > max) {
			batches.push(current);
			current = [];
			sum = 0;
		}
		current.push(id);
		sum += commentCount;
	}
	if (current.length > 0) batches.push(current);
	return batches;
}

export interface ExportFetchers {
	/** ID の課題（順番は問わない。削除された課題は返らない） */
	issues(ids: string[]): Promise<ExportIssue[]>;
	/** ID の課題のコメントを、課題ごとに古い順で、offset から EXPORT_COMMENT_PAGE 件まで */
	comments(ids: string[], offset: number): Promise<ExportComment[]>;
}

/**
 * ids（出力する順）の課題とコメントを集める。返ってこなかった課題（出力中に削除されたもの）は飛ばす。
 * onProgress は課題の束を取り終えるたびに、済んだ ID の数と全体の数で呼ぶ。signal で中止すると AbortError で終わる
 */
export async function collectExport(
	ids: string[],
	fetchers: ExportFetchers,
	opts: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {}
): Promise<{ issues: ExportIssue[]; comments: Map<string, ExportComment[]> }> {
	const { onProgress, signal } = opts;
	const issues: ExportIssue[] = [];
	const comments = new Map<string, ExportComment[]>();
	for (let start = 0; start < ids.length; start += EXPORT_ISSUE_CHUNK) {
		const chunk = ids.slice(start, start + EXPORT_ISSUE_CHUNK);
		signal?.throwIfAborted();
		const byId = new Map((await fetchers.issues(chunk)).map((i) => [i.id, i]));
		const found = chunk.flatMap((id) => byId.get(id) ?? []);
		issues.push(...found);
		for (const batch of commentBatches(found)) {
			for (let offset = 0; ; offset += EXPORT_COMMENT_PAGE) {
				signal?.throwIfAborted();
				const page = await fetchers.comments(batch, offset);
				for (const c of page) {
					const list = comments.get(c.issueId);
					if (list) list.push(c);
					else comments.set(c.issueId, [c]);
				}
				if (page.length < EXPORT_COMMENT_PAGE) break;
			}
		}
		onProgress?.(Math.min(start + EXPORT_ISSUE_CHUNK, ids.length), ids.length);
	}
	// 最後の取得の途中で中止されたときも、出来上がったものを返さない
	signal?.throwIfAborted();
	return { issues, comments };
}
