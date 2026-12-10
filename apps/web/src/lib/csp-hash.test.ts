import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { inlineScriptHashes } from './csp-hash';

const sha256 = (s: string) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;

describe('inlineScriptHashes', () => {
	it('src の無い <script> の中身ごとにハッシュを返し、src のあるものは数えない', () => {
		expect(inlineScriptHashes('<script>a()</script><script src="/x.js"></script>')).toEqual([
			sha256('a()')
		]);
	});

	it('属性付きの <script> も中身（前後の空白・改行を含む）で計算する', () => {
		expect(
			inlineScriptHashes('<script type="module">b</script>\n<script>\n\t\tc();\n\t</script>')
		).toEqual([sha256('b'), sha256('\n\t\tc();\n\t')]);
	});

	it('<script> が無ければ空', () => {
		expect(inlineScriptHashes('<html><body></body></html>')).toEqual([]);
	});
});
