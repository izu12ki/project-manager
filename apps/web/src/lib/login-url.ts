/** ログイン画面への URL。ログイン後に今の画面へ戻れるよう、パスとクエリを redirectTo に入れる */
export function loginUrlFor(url: { pathname: string; search: string }): string {
	return `/login?redirectTo=${encodeURIComponent(url.pathname + url.search)}`;
}

/**
 * ブラウザ専用。ログイン画面へページごと移る。
 * 同じ URL を読み込み直すと静的な枠がまた返り、ログインにたどり着けない。
 * `replace` なので、戻るボタンで同じ画面に戻って閉じ込められることもない
 */
export function goToLogin(): void {
	location.replace(loginUrlFor(location));
}
