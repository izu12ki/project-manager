import { describe, expect, it } from 'vitest';
import { encodeShiftJis } from '#lib/shift-jis.ts';

const hex = (s: string) =>
	[...encodeShiftJis(s).bytes].map((b) => b.toString(16).padStart(2, '0')).join(' ');

describe('encodeShiftJis', () => {
	it('ASCII はそのまま（\\ と ~ も 1 バイト）', () => {
		expect(hex('a,\\~\n')).toBe('61 2c 5c 7e 0a');
	});

	it('かな・漢字・半角カナ', () => {
		expect(hex('あ漢ｱ')).toBe('82 a0 8a bf b1');
	});

	it('NEC 特殊文字と IBM 拡張は CP932 の位置', () => {
		expect(hex('①')).toBe('87 40');
		// 0xEE 0xEF（NEC 選定 IBM 拡張）ではなく 0xFA 0x40
		expect(hex('ⅰ')).toBe('fa 40');
		expect(hex('～')).toBe('81 60');
	});

	it('Mac で入力されやすい字は CP932 の字に寄せる', () => {
		expect(hex('\u301c')).toBe('81 60');
		expect(hex('\u2014')).toBe('81 5c');
		expect(hex('\u2016')).toBe('81 61');
		expect(hex('\u2212')).toBe('81 7c');
		expect(hex('¢£¬')).toBe('81 91 81 92 81 ca');
		expect(hex('¥')).toBe('5c');
	});

	it('濁点・半濁点が分かれた字（Mac のファイル名に多い NFD）は合わせてから変換する', () => {
		const nfd = 'ガイド.pdf パ'.normalize('NFD');
		expect(nfd).not.toBe('ガイド.pdf パ');
		expect(encodeShiftJis(nfd)).toEqual(encodeShiftJis('ガイド.pdf パ'));
		expect(encodeShiftJis(nfd).replaced).toBe(0);
	});

	it('CJK 互換漢字は NFC に寄せずそのまま変換する', () => {
		// U+FA10（塚の異体字）は NFC にすると U+585A（塚）になるが、CP932 にはそのままの字がある
		expect(hex('\ufa10')).toBe('fa 9c');
	});

	it('ノーブレークスペースは空白にする', () => {
		expect(hex('a\u00a0b')).toBe('61 20 62');
	});

	it('表にない字は ? にして数える（サロゲートペアは 1 字）', () => {
		const r = encodeShiftJis('a😀𠮷\ue000b');
		expect([...r.bytes]).toEqual([0x61, 0x3f, 0x3f, 0x3f, 0x62]);
		expect(r.replaced).toBe(3);
	});

	it('置き換えがなければ 0', () => {
		expect(encodeShiftJis('課題').replaced).toBe(0);
	});

	it('CP932 の字だけの文は TextDecoder で読み戻すと同じ', () => {
		const s = '課題「ACME-12」を①で直す～ｶﾅ、全角ＡＢＣ';
		expect(new TextDecoder('shift_jis').decode(encodeShiftJis(s).bytes)).toBe(s);
	});
});
