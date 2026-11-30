// 入力から決まる ID。同じ操作を送り直したときに、同じ行を指して二重に書かないために使う
// （画面のまとめて操作の通知・コメント。操作 ID はブラウザが作る）。

const encoder = new TextEncoder();

/**
 * parts を \0 で連結した SHA-256 の先頭 16 バイトから、UUID の形（version 8・variant 10）の小文字の文字列を作る。
 * 同じ入力なら同じ値。区切りを入れるので ('ab', 'c') と ('a', 'bc') は別の値になる
 */
export async function derivedId(...parts: string[]): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', encoder.encode(parts.join('\u0000')));
	const b = new Uint8Array(digest, 0, 16);
	b[6] = (b[6] & 0x0f) | 0x80;
	b[8] = (b[8] & 0x3f) | 0x80;
	const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
