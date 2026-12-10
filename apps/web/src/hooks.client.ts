import type { ClientInit } from '@sveltejs/kit/hooks';
import { goToLogin } from '#lib/login-url.ts';

/**
 * 開いたままの画面での書き込み（画面の関数の form・command）が、セッション切れ（別のタブでのログアウト・
 * 無効化・期限切れ）で断られたら（401、hooks.server.ts）、ログイン画面へページごと移る
 * （同じ URL を読み込み直すと静的な枠がまた返る）。そのままでは「エラーが発生しました」とだけ出て、なぜ書けないのかわからない。
 * 読み込み（GET）の 401 は、遷移の途中なら +layout.svelte がログイン画面へ移る。遷移の後の未読数の取り直しの
 * ような裏の読み込みでは、入力中の内容を消さないよう移らない
 */
export const init: ClientInit = () => {
	const nativeFetch = window.fetch;
	window.fetch = async (input, init) => {
		const res = await nativeFetch(input, init);
		if (
			res.status === 401 &&
			init?.method === 'POST' &&
			new URL(res.url).pathname.startsWith('/_app/remote/')
		) {
			goToLogin();
			// 移るまで、呼び出し元にエラーを返さない（エラーの通知を出さない）
			return new Promise<Response>(() => {});
		}
		return res;
	};
	// bfcache から復元された画面は、ログアウト後でもセッションを確かめずにそのまま出る。
	// 読み込み直して、セッションがなければログイン画面へ行かせる
	window.addEventListener('pageshow', (e) => {
		if (e.persisted) location.reload();
	});
};
