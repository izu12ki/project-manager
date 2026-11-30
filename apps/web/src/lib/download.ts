// ブラウザで作ったファイル（CSV 出力など）を保存させる。

/**
 * URL を解放するまでの時間。Safari は初めてダウンロードするサイトで許可を尋ね、その間に URL を解放されると
 * 保存に失敗するので、すぐには解放しない
 */
const URL_LIFETIME_MS = 60_000;

export function downloadFile(parts: BlobPart[], filename: string, type: string): void {
	const url = URL.createObjectURL(new Blob(parts, { type }));
	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	// 文書に足さずに押しても保存が始まる（今のブラウザ）
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), URL_LIFETIME_MS);
}
