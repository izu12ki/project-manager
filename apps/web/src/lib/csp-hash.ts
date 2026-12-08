import { createHash } from 'node:crypto';

/**
 * HTML の中のインラインスクリプト（src の無い <script>）ごとの CSP のハッシュ（`'sha256-<base64>'`）。
 * app.html のスクリプトを CSP の script-src で許すのに使う（vite.config.ts）。
 * 静的な枠は SvelteKit がプリレンダーとして描くので nonce を使えず、ハッシュで許すしかない。
 * 手で書き写すとスクリプトを直したときに食い違って止められるので、ビルドのたびに app.html から計算する。
 * ブラウザは要素の中身をそのまま（前後の空白・改行を含めて）ハッシュにするので、中身は手を加えずに使う
 */
export function inlineScriptHashes(html: string): string[] {
	const hashes: string[] = [];
	for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
		if (/\ssrc\s*=/i.test(attrs)) continue;
		hashes.push(`'sha256-${createHash('sha256').update(body).digest('base64')}'`);
	}
	return hashes;
}
