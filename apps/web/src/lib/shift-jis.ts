// 文字列を Shift_JIS（Windows の CP932）のバイト列にする。CSV 出力でブラウザから使う（$lib/server を import しない）。
// TextEncoder は UTF-8 しか書けないので、ブラウザ（と Node）の TextDecoder('shift_jis') から逆引きの表を作る。
// 表は WHATWG の Shift_JIS エンコーダーと同じ: 重複する字は最初の位置、NEC 選定 IBM 拡張（ポインター 8272〜8835）は使わない。

const REPLACEMENT = 0x3f; // '?'

/**
 * ブラウザの Shift_JIS は CP932 の対応（0x8160 は U+FF5E など）なので、Mac で入力されやすい字（JIS の対応の字）は
 * 表にない。そのままだと「?」になるので、同じ見た目の CP932 の字のバイトに寄せる
 */
const EXTRA: [number, number][] = [
	[0x00a5, 0x5c], // ¥
	[0x203e, 0x7e], // ‾
	[0x2212, 0x817c], // −
	[0x301c, 0x8160], // 〜
	[0x2016, 0x8161], // ‖
	[0x00a2, 0x8191], // ¢
	[0x00a3, 0x8192], // £
	[0x00ac, 0x81ca], // ¬
	[0x2014, 0x815c], // —
	[0x00a0, 0x20] // ノーブレークスペース（Mac の Option+Space）は空白に
];

let table: Map<number, number> | undefined;

/** コードポイント → バイト（1 バイトはそのまま、2 バイトは lead << 8 | trail） */
function buildTable(): Map<number, number> {
	const t = new Map<number, number>();
	for (let b = 0; b < 0x80; b++) t.set(b, b);
	for (let b = 0xa1; b <= 0xdf; b++) t.set(0xff61 + b - 0xa1, b);
	const dec = new TextDecoder('shift_jis');
	for (let pointer = 0; pointer < 11280; pointer++) {
		if (pointer >= 8272 && pointer <= 8835) continue;
		const lead = Math.floor(pointer / 188);
		const trail = pointer % 188;
		const l = lead + (lead < 0x1f ? 0x81 : 0xc1);
		const tr = trail + (trail < 0x3f ? 0x40 : 0x41);
		const ch = dec.decode(Uint8Array.of(l, tr));
		const cp = ch.codePointAt(0) ?? 0xfffd;
		// 外字（私用領域）は、読み込む側で別の字になるので出さない
		if (ch.length !== 1 || cp === 0xfffd || (cp >= 0xe000 && cp <= 0xf8ff)) continue;
		if (!t.has(cp)) t.set(cp, (l << 8) | tr);
	}
	for (const [cp, bytes] of EXTRA) if (!t.has(cp)) t.set(cp, bytes);
	return t;
}

/**
 * 表にない字は「?」にし、その数（コードポイント単位）を replaced に返す。
 * 濁点・半濁点などが分かれた字（Mac のファイル名に多い NFD の「カ」＋「゙」）は、合わせた字（NFC）にしてから変換する。
 * 文全体を NFC にはしない（CJK 互換漢字が統合漢字に置き換わり、CP932 にある字が別の字になるため）
 */
export function encodeShiftJis(text: string): { bytes: Uint8Array; replaced: number } {
	table ??= buildTable();
	const composed = text.replace(/\P{M}\p{M}+/gu, (s) => s.normalize('NFC'));
	const out = new Uint8Array(composed.length * 2);
	let n = 0;
	let replaced = 0;
	for (const ch of composed) {
		const b = table.get(ch.codePointAt(0) ?? 0);
		if (b === undefined) {
			out[n++] = REPLACEMENT;
			replaced++;
		} else if (b > 0xff) {
			out[n++] = b >> 8;
			out[n++] = b & 0xff;
		} else out[n++] = b;
	}
	return { bytes: out.subarray(0, n), replaced };
}
