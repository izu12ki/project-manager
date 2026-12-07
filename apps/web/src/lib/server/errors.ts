import { error, fail, isHttpError, isRedirect } from '@sveltejs/kit';

/**
 * restricted は管理者の設定（重い操作を使えるロール）で使えない操作。forbidden と違い 404 にせず、理由を 403 で返す
 * （断るのは設定だけを見たうえでなので、プロジェクトや課題があるかは漏れない）
 */
export type ErrorCode =
	| 'not_found'
	| 'forbidden'
	| 'unauthorized'
	| 'validation'
	| 'conflict'
	| 'rate_limited'
	| 'restricted';

export class AppError extends Error {
	constructor(
		public code: ErrorCode,
		message: string,
		public fields?: Record<string, string[]>
	) {
		super(message);
		this.name = 'AppError';
	}
}

const GENERIC_ERROR = { message: 'エラーが発生しました。時間をおいて再度お試しください' };

/**
 * handleError（hooks.server.ts）で画面に返す本文。SvelteKit 3 は error(400, …) などアプリが投げた HTTP エラーにも
 * handleError を呼ぶので、決まった文言で上書きすると、command の入力エラー（「500 件を超えています」など）が画面に届かない。
 * アプリが書いた文言はそのまま残し（undefined を返すと元の本文のまま）、404 の Not found・SvelteKit 自身のエラー・
 * 想定外のエラーは決まった文言にする
 */
export function publicErrorBody(input: {
	kind: 'app' | 'framework' | 'unknown' | 'validation';
	error: unknown;
}): { message: string } | undefined {
	if (input.kind === 'app' && (input.error as { message?: unknown }).message !== 'Not found') {
		return undefined;
	}
	return GENERIC_ERROR;
}

/** DB のエラー（cause をたどる）が、一意インデックス column（「表.列」の形）に当たったものか */
export function isUniqueViolation(e: unknown, column: string): boolean {
	for (let x = e; x; x = (x as { cause?: unknown }).cause) {
		const message = x instanceof Error ? x.message : String(x);
		if (message.includes('UNIQUE constraint failed') && message.includes(column)) return true;
	}
	return false;
}

const FAIL_STATUS = { validation: 400, conflict: 409, rate_limited: 429, restricted: 403 } as const;

export async function handleAction<T>(fn: () => Promise<T>) {
	try {
		return await fn();
	} catch (e) {
		if (!(e instanceof AppError)) throw e;
		if (e.code === 'not_found' || e.code === 'forbidden' || e.code === 'unauthorized')
			error(404, 'Not found');
		return fail(FAIL_STATUS[e.code], { message: e.message, fields: e.fields ?? {} });
	}
}

export async function handleLoad<T>(fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (e) {
		if (isRedirect(e) || isHttpError(e) || !(e instanceof AppError)) throw e;
		if (e.code === 'not_found' || e.code === 'forbidden' || e.code === 'unauthorized')
			error(404, 'Not found');
		error(e.code === 'restricted' ? 403 : 400, e.message);
	}
}
