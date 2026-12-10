// ブラウザで作ったファイル（CSV 出力など）を保存させる。
import { goToLogin } from '#lib/login-url.ts';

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
	// リダイレクトは追いかけない。セッションが切れていると、サーバーはログイン画面へ 303 で移す（hooks.server.ts）。
	// 追いかけると 200 の HTML（ログイン画面）を受け取り、ok だけ見るとそれがファイルとして保存される。
	// `+server.ts` は移さないので、移されたら（opaqueredirect）セッション切れとして、ログイン画面へページごと移る
	const res = await fetch(url, { redirect: 'manual' });
	if (res.type === 'opaqueredirect') {
		goToLogin();
		// 移るまで解決しない（hooks.client.ts と同じ）。呼び出し元が失敗の通知を出したり、
		// ボタンを押せる状態に戻したりしないように
		return new Promise<never>(() => {});
	}
	if (!res.ok) throw new Error(`download failed: ${res.status}`);
	downloadFile([await res.blob()], filename, res.headers.get('content-type') ?? '');
}
