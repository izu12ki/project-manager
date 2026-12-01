import { describe, expect, it } from 'vitest';
import {
	appliesTo,
	changedCustomFields,
	customFieldsFromForm,
	customValueCsv,
	customValueText,
	isReservedFieldName,
	parseCustomValue,
	parseCustomValueCsv,
	existingCustomValues,
	visibleCustomValues,
	type CustomFieldDef
} from './custom-fields';

const def = (o: Partial<CustomFieldDef> = {}): CustomFieldDef => ({
	id: 'f',
	name: '属性',
	type: 'text',
	description: '',
	required: false,
	issueTypeIds: [],
	items: [],
	...o
});
const items = [
	{ id: 'a', name: '高' },
	{ id: 'b', name: '低' }
];

describe('parseCustomValue', () => {
	it('空・空白だけ・[]・null は未設定', () => {
		for (const raw of ['', '  ', [], null]) {
			expect(parseCustomValue(def({ type: 'text' }), raw)).toEqual({ ok: true, value: null });
		}
		expect(parseCustomValue(def({ type: 'checkbox', items }), [''])).toEqual({
			ok: true,
			value: null
		});
	});

	it('文字列は 255 文字・改行なし、文章は 10,000 文字。trim しない', () => {
		expect(parseCustomValue(def({ type: 'text' }), ' a ')).toEqual({ ok: true, value: ' a ' });
		expect(parseCustomValue(def({ type: 'text' }), 'a\nb')).toEqual({
			ok: false,
			message: '255文字以内で、改行なしで入力してください'
		});
		expect(parseCustomValue(def({ type: 'text' }), 'x'.repeat(256))).toMatchObject({ ok: false });
		expect(parseCustomValue(def({ type: 'textarea' }), 'a\nb')).toEqual({
			ok: true,
			value: 'a\nb'
		});
		expect(parseCustomValue(def({ type: 'textarea' }), 'x'.repeat(10_001))).toEqual({
			ok: false,
			message: '10,000文字以内で入力してください'
		});
	});

	it('文章の CRLF・CR は LF にそろえる', () => {
		expect(parseCustomValue(def({ type: 'textarea' }), 'a\r\nb\rc')).toEqual({
			ok: true,
			value: 'a\nb\nc'
		});
	});

	it('数値は整数 12 桁・小数 4 桁まで、負も可。文字列でも数でも受ける', () => {
		expect(parseCustomValue(def({ type: 'number' }), '-12.5')).toEqual({ ok: true, value: -12.5 });
		expect(parseCustomValue(def({ type: 'number' }), 3)).toEqual({ ok: true, value: 3 });
		for (const raw of ['1e5', 1e21, '1.23456', '1,000', '１２', '3h', NaN]) {
			expect(parseCustomValue(def({ type: 'number' }), raw)).toMatchObject({
				ok: false,
				message: '数値で入力してください（整数12桁・小数4桁まで）'
			});
		}
	});

	it('日付は暦にある YYYY-MM-DD', () => {
		expect(parseCustomValue(def({ type: 'date' }), '2026-12-01')).toEqual({
			ok: true,
			value: '2026-12-01'
		});
		expect(parseCustomValue(def({ type: 'date' }), '2026-02-30')).toEqual({
			ok: false,
			message: '日付の形式が正しくありません'
		});
		expect(parseCustomValue(def({ type: 'date' }), 20261201)).toMatchObject({ ok: false });
	});

	it('選択肢は ID。複数は重複を除いて選択肢の順。知らない ID は「選択肢が見つかりません」', () => {
		expect(parseCustomValue(def({ type: 'radio', items }), 'b')).toEqual({ ok: true, value: 'b' });
		expect(parseCustomValue(def({ type: 'multiSelect', items }), ['b', 'a', 'b'])).toEqual({
			ok: true,
			value: ['a', 'b']
		});
		expect(parseCustomValue(def({ type: 'checkbox', items }), 'b')).toEqual({
			ok: true,
			value: ['b']
		});
		expect(parseCustomValue(def({ type: 'select', items }), 'z')).toEqual({
			ok: false,
			message: '選択肢が見つかりません'
		});
		expect(parseCustomValue(def({ type: 'select', items }), ['a'])).toMatchObject({ ok: false });
	});
});

describe('existingCustomValues', () => {
	it('消した属性・消した選択肢の値だけ落とし、種別では落とさない', () => {
		const defs = [
			def({ id: 'f1', type: 'checkbox', items }),
			def({ id: 'f2', type: 'text', issueTypeIds: ['bug'] })
		];
		expect(existingCustomValues(defs, { f1: ['zz', 'b'], f2: 'x', gone: 'y' })).toEqual({
			f1: ['b'],
			f2: 'x'
		});
		expect(existingCustomValues(defs, { f1: ['zz'], f2: '' })).toEqual({});
	});
});

describe('visibleCustomValues', () => {
	it('消した属性・出さない属性・消した選択肢を落とし、空になったキーも落とす', () => {
		const defs = [
			def({ id: 'f1', type: 'checkbox', items }),
			def({ id: 'f2', type: 'text', issueTypeIds: ['bug'] })
		];
		expect(visibleCustomValues(defs, 'task', { f1: ['zz', 'b'], f2: 'x', gone: 'y' })).toEqual({
			f1: ['b']
		});
		expect(visibleCustomValues(defs, 'bug', { f1: ['zz'], f2: 'x' })).toEqual({ f2: 'x' });
	});

	it('選択肢の配列は選択肢の順に並べ直す', () => {
		const defs = [def({ id: 'f1', type: 'multiSelect', items })];
		expect(visibleCustomValues(defs, null, { f1: ['b', 'a'] })).toEqual({ f1: ['a', 'b'] });
	});

	it('issueTypeIds が [] ならすべて（種別なしを含む）、指定ありなら種別なしには出さない', () => {
		expect(appliesTo(def({ issueTypeIds: [] }), null)).toBe(true);
		expect(appliesTo(def({ issueTypeIds: ['bug'] }), null)).toBe(false);
		expect(appliesTo(def({ issueTypeIds: ['bug'] }), 'bug')).toBe(true);
	});
});

describe('CSV', () => {
	it('選択肢は名前を「,」で、日付は YYYY/MM/DD、未設定は空', () => {
		expect(customValueCsv(def({ type: 'checkbox', items }), ['a', 'b'])).toBe('高,低');
		expect(customValueCsv(def({ type: 'date' }), '2026-12-01')).toBe('2026/12/01');
		expect(customValueCsv(def({ type: 'number' }), undefined)).toBe('');
	});

	it('parseCustomValueCsv: 「A, B」は読み、選択肢にない名前・1,000・3h・空白だけは null', () => {
		expect(parseCustomValueCsv(def({ type: 'multiSelect', items }), '高, 低')).toEqual(['a', 'b']);
		expect(parseCustomValueCsv(def({ type: 'select', items }), '中')).toBeNull();
		expect(parseCustomValueCsv(def({ type: 'select', items }), ' 高 ')).toBe('a');
		expect(parseCustomValueCsv(def({ type: 'radio', items }), '低')).toBe('b');
		expect(parseCustomValueCsv(def({ type: 'multiSelect', items }), '高, 中')).toBeNull();
		expect(parseCustomValueCsv(def({ type: 'number' }), '1,000')).toBeNull();
		expect(parseCustomValueCsv(def({ type: 'number' }), '3h')).toBeNull();
		expect(parseCustomValueCsv(def({ type: 'date' }), '2026/1/5')).toBe('2026-01-05');
		expect(parseCustomValueCsv(def({ type: 'text' }), '  ')).toBeNull();
	});
});

it('customValueText: 選択肢は「、」、数値は String(n)', () => {
	expect(customValueText(def({ type: 'multiSelect', items }), ['a', 'b'])).toBe('高、低');
	expect(customValueText(def({ type: 'number' }), 2.5)).toBe('2.5');
	expect(customValueText(def({ type: 'date' }), '2026-12-01')).toBe('2026-12-01');
	expect(customValueText(def({ type: 'text' }), undefined)).toBeNull();
});

it('customFieldsFromForm: cf: は文字列、cfm: は空を除いた配列（全部外すと []）', () => {
	const fd = new FormData();
	fd.append('cf:f1', 'x');
	fd.append('cfm:f2', '');
	fd.append('cfm:f3', '');
	fd.append('cfm:f3', 'a');
	fd.append('title', 't');
	expect(customFieldsFromForm(fd)).toEqual({ f1: 'x', f2: [], f3: ['a'] });
});

it('isReservedFieldName: CSV の決まった列とコメントN', () => {
	expect(isReservedFieldName('件名')).toBe(true);
	expect(isReservedFieldName('コメント3')).toBe(true);
	expect(isReservedFieldName('発生環境')).toBe(false);
});

describe('changedCustomFields', () => {
	const only = (id: string, issueTypeIds: string[]): CustomFieldDef => ({
		id,
		name: id,
		type: 'text',
		description: '',
		required: false,
		issueTypeIds,
		items: []
	});
	const defs = [only('a', ['A']), only('b', [])];

	it('変えた属性だけを返し、空は null にする', () => {
		expect(changedCustomFields(defs, 'A', { a: 'x', b: 'y' }, { a: 'x', b: '' })).toEqual({
			b: null
		});
	});

	it('その種別に出さない属性は、古い欄の入力が残っていても送らない（種別を変えて保存できる）', () => {
		// 種別 A の課題で、A だけの欄に値がある。種別 B を選んだ直後は欄がまだ画面にある
		expect(changedCustomFields(defs, 'B', { b: 'y' }, { a: 'x', b: 'y' })).toEqual({});
		expect(changedCustomFields(defs, 'B', {}, { a: 'new' })).toEqual({});
	});
});
