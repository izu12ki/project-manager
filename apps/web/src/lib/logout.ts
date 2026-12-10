/**
 * ブラウザ専用。ログアウトして、ログイン画面へ移る。
 * 静的な枠ではフォームの POST が Worker に届かず 405 になるため、JS から送る。
 * 失敗したら Error を投げる（呼び出し側がトーストを出す）
 */
export async function logout(): Promise<void> {
	const res = await fetch('/logout', { method: 'POST' });
	if (!res.ok) throw new Error(`ログアウトに失敗しました (${res.status})`);
	// bfcache に残ったこの画面が、「戻る」で中身ごと復元されて見えないよう先に消す
	document.body.replaceChildren();
	// 履歴に 1 つ足す（今のフォーム送信と同じ）
	location.href = '/login';
}
