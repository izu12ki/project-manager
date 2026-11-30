// 課題一覧のまとめて操作。ブラウザとサーバーで共有する（$lib/server と Svelte を import しない）。
// 1 回のリクエストの CPU 時間を Workers の無料プランの 10ms に収めるため、選んだ課題をブラウザから BULK_EDIT_CHUNK 件ずつ送る。

/** 1 回の操作で選べる課題の数（「条件に一致するすべて」の番号を 1 回のリクエストで取れる数） */
export const BULK_EDIT_MAX = 500;
/** 1 回のリクエストで変える課題の数 */
export const BULK_EDIT_CHUNK = 25;
/** 上限を超えたときの文言（サーバーと画面で使う） */
export const BULK_EDIT_OVER_LIMIT = '500 件を超えています。絞り込んでください';

/** 選択を保つときに見ない、課題一覧の URL のクエリ（ページと並び順） */
const IGNORED_PARAMS = new Set(['page', 'sort', 'order']);

/**
 * 選択を保つ範囲。URL のクエリから page・sort・order を除き、キーで並べた文字列。これが変わったら（絞り込みを変えたら）
 * 選択を外す（見えていない課題を変えないように）
 */
export function selectionScope(search: string): string {
	const entries = [...new URLSearchParams(search)].filter(([k]) => !IGNORED_PARAMS.has(k));
	entries.sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1));
	return new URLSearchParams(entries).toString();
}

/** 1 回のリクエストの結果。done は書けた（すでに同じ値だった課題も含む）課題の番号 */
export type BulkEditChunkResult = {
	done: number[];
	skipped: { number: number; message: string }[];
};

/** 送り終えた（止まった）ときの結果。remaining はまだ送っていない（書けたか分からない分も含む）番号 */
export type BulkEditOutcome = BulkEditChunkResult & { remaining: number[]; error?: unknown };

/**
 * numbers を BULK_EDIT_CHUNK 件ずつ順に send する。送る前に signal を見て、中止なら残りを remaining に入れて返す。
 * send が投げたら、その束から後を remaining に入れて error を付けて返す（投げない。通信が切れたときは、その束が
 * 書かれたか分からないが、サーバーは送り直しても二重に書かない）。onProgress は束ごとに送り終えた数を渡す
 */
export async function runBulkEdit(
	numbers: number[],
	send: (chunk: number[]) => Promise<BulkEditChunkResult>,
	opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}
): Promise<BulkEditOutcome> {
	const out: BulkEditOutcome = { done: [], skipped: [], remaining: [] };
	for (let start = 0; start < numbers.length; start += BULK_EDIT_CHUNK) {
		if (opts.signal?.aborted) {
			out.remaining = numbers.slice(start);
			return out;
		}
		const chunk = numbers.slice(start, start + BULK_EDIT_CHUNK);
		let result: BulkEditChunkResult;
		try {
			result = await send(chunk);
		} catch (error) {
			out.remaining = numbers.slice(start);
			out.error = error;
			return out;
		}
		out.done.push(...result.done);
		out.skipped.push(...result.skipped);
		opts.onProgress?.(start + chunk.length, numbers.length);
	}
	return out;
}
