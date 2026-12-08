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

/**
 * URL のファイルを fetch で取って保存させる（添付ファイル）。
 * `<a href download>` は使わない。リンクを押すのはブラウザの移動（ナビゲーション）で、
 * 直接開くのと同じく静的な枠（index.html）が返り、枠が保存されるおそれがある。
 * fetch の `Accept` は `text/html` ではないので、同じ URL の `+server.ts` に届き、中身が返る。
 * 同じ名前の downloadFile は、ブラウザで作った中身を渡す別の用途（CSV 出力）で既に使われている
 */
export async function downloadUrl(url: string, filename: string): Promise<void> {
	// リダイレクトは受け付けない。セッションが切れていると、サーバーはログイン画面へ 303 で移し、
	// fetch は追いかけて 200 の HTML（ログイン画面）を受け取る。ok だけ見ると、それがファイルとして保存される。
	// `+server.ts` は移さないので、移されたら失敗として扱う
	const res = await fetch(url, { redirect: 'error' });
	if (!res.ok || res.redirected) throw new Error(`download failed: ${res.status}`);
	downloadFile([await res.blob()], filename, res.headers.get('content-type') ?? '');
}
