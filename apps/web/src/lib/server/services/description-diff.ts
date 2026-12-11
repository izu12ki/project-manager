import type { IssueChangeItem } from '#lib/labels.ts';

/** 本文の変更履歴（前後の全文）の圧縮。issue_change.description_diff に入れる */

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream) {
	const writer = stream.writable.getWriter();
	// 書き込みの完了は読み出しと並行して待つ（先に待つと詰まる）
	void writer.write(bytes as Uint8Array<ArrayBuffer>).catch(() => {});
	void writer.close().catch(() => {});
	return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

/** [before, after] の JSON（UTF-8）を deflate-raw で圧縮する */
export function compressDescriptionDiff(before: string, after: string): Promise<Uint8Array> {
	const json = new TextEncoder().encode(JSON.stringify([before, after]));
	return pipe(json, new CompressionStream('deflate-raw'));
}

export async function decompressDescriptionDiff(
	bytes: Uint8Array
): Promise<{ before: string; after: string }> {
	const json = new TextDecoder().decode(await pipe(bytes, new DecompressionStream('deflate-raw')));
	const [before, after] = JSON.parse(json) as [string, string];
	return { before, after };
}

/**
 * 履歴の行（issue_change の insert）に入れる形にする。本文の前後（from・to が文字列）は圧縮して
 * description_diff 列に入れる Buffer で返し、項目は { from: null, to: null } にする。ほかの項目は変えない
 */
export async function toStoredChanges(
	changes: IssueChangeItem[]
): Promise<{ changes: IssueChangeItem[]; descriptionDiff: Buffer | null }> {
	let descriptionDiff: Buffer | null = null;
	const stored: IssueChangeItem[] = [];
	for (const c of changes) {
		if (c.field === 'description' && typeof c.from === 'string' && typeof c.to === 'string') {
			const bytes = await compressDescriptionDiff(c.from, c.to);
			// blob の buffer モードの列は Buffer を受ける。コピーせずに同じメモリを指す
			descriptionDiff = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
			stored.push({ field: 'description', from: null, to: null });
		} else {
			stored.push(c);
		}
	}
	return { changes: stored, descriptionDiff };
}

/**
 * 読んだ BLOB を Uint8Array にそろえる。drizzle の blob（buffer モード）は D1 でも libsql でも Buffer を返す。
 * ドライバーが変わって ArrayBuffer・数値の配列になっても読めるようにしておく。
 * ほかの形はドライバーの不具合なので、not_found にせず内部エラー（500 として記録される）にする
 */
export function blobBytes(raw: unknown): Uint8Array {
	if (raw instanceof Uint8Array) return raw;
	if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
	if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
	if (Array.isArray(raw)) return Uint8Array.from(raw as number[]);
	throw new Error(
		`本文の変更履歴の BLOB の形が分かりません: ${Object.prototype.toString.call(raw)}`
	);
}
