// カスタム属性（Backlog の「カスタム属性」）の値の決まり。画面・API・Webhook・CSV で共有する。
// Svelte と $lib/server を import しない（ブラウザと Node のテストからも使う）
import { toIsoDate } from '#lib/backlog-issues.ts';
import { BACKLOG_EXPORT_COLUMNS } from '#lib/backlog-export-columns.ts';

export const CUSTOM_FIELD_TYPES = [
	'text',
	'textarea',
	'number',
	'date',
	'select',
	'multiSelect',
	'checkbox',
	'radio'
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const CUSTOM_FIELD_TYPE_LABEL: Record<CustomFieldType, string> = {
	text: '文字列',
	textarea: '文章',
	number: '数値',
	date: '日付',
	select: '単一リスト',
	multiSelect: '複数リスト',
	checkbox: 'チェックボックス',
	radio: 'ラジオ'
};

export type CustomFieldItem = { id: string; name: string };
export type CustomFieldDef = {
	id: string;
	name: string;
	type: CustomFieldType;
	description: string;
	required: boolean;
	/** [] ならすべての種別（種別なしを含む） */
	issueTypeIds: string[];
	items: CustomFieldItem[];
};

/** 課題に入る値。選択肢の形式は選択肢の ID（複数は配列）、数値は number、それ以外は文字列 */
export type CustomValue = string | number | string[];
export type CustomValues = Record<string, CustomValue>;
/** 更新の差分。null はその属性を未設定に戻す */
export type CustomValuesPatch = Record<string, CustomValue | null>;

export const MAX_CUSTOM_FIELDS = 30;
export const MAX_CUSTOM_FIELD_ITEMS = 100;
export const CUSTOM_TEXT_MAX = 255;
export const CUSTOM_TEXTAREA_MAX = 10_000;

export const hasItems = (type: CustomFieldType): boolean =>
	type === 'select' || type === 'multiSelect' || type === 'checkbox' || type === 'radio';
export const isMulti = (type: CustomFieldType): boolean =>
	type === 'multiSelect' || type === 'checkbox';

/** この種別の課題に出す属性か。issueTypeIds が [] ならすべて、指定ありなら種別なしには出さない */
export function appliesTo(def: CustomFieldDef, typeId: string | null): boolean {
	return def.issueTypeIds.length === 0 || (typeId !== null && def.issueTypeIds.includes(typeId));
}

/** CSV の決まった列名（コメントN を含む）と同じ名前は属性名に使えない */
export function isReservedFieldName(name: string): boolean {
	return (BACKLOG_EXPORT_COLUMNS as readonly string[]).includes(name) || /^コメント\d+$/.test(name);
}

const NUMBER = /^-?\d{1,12}(?:\.\d{1,4})?$/;
const NUMBER_MESSAGE = '数値で入力してください（整数12桁・小数4桁まで）';
const DATE_MESSAGE = '日付の形式が正しくありません';
const ITEM_MESSAGE = '選択肢が見つかりません';

/** 選択肢の ID を選択肢の順に並べ直し、知らない ID を落とす */
const inItemOrder = (def: CustomFieldDef, ids: string[]): string[] =>
	def.items.filter((it) => ids.includes(it.id)).map((it) => it.id);

/**
 * 入力（画面は文字列・文字列の配列、API は数・文字列・配列・null）を値にする。
 * 空（''・空白だけ・[]・null）は未設定（value: null）。文字列・文章は trim せずそのまま入れる
 */
export function parseCustomValue(
	def: CustomFieldDef,
	raw: unknown
): { ok: true; value: CustomValue | null } | { ok: false; message: string } {
	const fail = (message: string) => ({ ok: false as const, message });
	const unset = { ok: true as const, value: null };
	if (raw === null || raw === undefined) return unset;

	// 配列は空文字を除く。空になれば未設定
	let list: string[] | null = null;
	if (Array.isArray(raw)) {
		if (raw.some((x) => typeof x !== 'string')) return fail(messageFor(def.type));
		list = (raw as string[]).filter((x) => x !== '');
		if (list.length === 0) return unset;
	}

	if (hasItems(def.type)) {
		// 単一の形式は配列を受けない。複数の形式は文字列 1 つも ID 1 つとして受ける（フォームは 1 つだけ送る）
		if (list !== null && !isMulti(def.type)) return fail(ITEM_MESSAGE);
		const ids = list ?? (typeof raw === 'string' ? [raw] : null);
		if (ids === null) return fail(ITEM_MESSAGE);
		const given = ids.filter((x) => x.trim() !== '');
		if (given.length === 0) return unset;
		if (given.some((id) => !def.items.some((it) => it.id === id))) return fail(ITEM_MESSAGE);
		return { ok: true, value: isMulti(def.type) ? inItemOrder(def, given) : given[0] };
	}

	// 選択肢を持たない形式は配列を受けない
	if (list !== null) return fail(messageFor(def.type));

	if (def.type === 'number') {
		if (typeof raw !== 'string' && typeof raw !== 'number') return fail(NUMBER_MESSAGE);
		const s = String(raw).trim();
		if (s === '') return unset;
		return NUMBER.test(s) ? { ok: true, value: Number(s) } : fail(NUMBER_MESSAGE);
	}

	if (typeof raw !== 'string') return fail(messageFor(def.type));
	if (raw.trim() === '') return unset;

	if (def.type === 'date') {
		const s = raw.trim();
		const valid =
			/^\d{4}-\d{2}-\d{2}$/.test(s) &&
			!Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
			new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
		return valid ? { ok: true, value: s } : fail(DATE_MESSAGE);
	}
	if (def.type === 'text') {
		return raw.length > CUSTOM_TEXT_MAX || /[\r\n]/.test(raw)
			? fail(messageFor('text'))
			: { ok: true, value: raw };
	}
	// 改行は LF にそろえる（ブラウザは textarea を LF で返すので、CRLF のまま持つと次の保存が偽の変更になる）
	const text = raw.replace(/\r\n?/g, '\n');
	return text.length > CUSTOM_TEXTAREA_MAX
		? fail(messageFor('textarea'))
		: { ok: true, value: text };
}

/** 形が合わない・上限を超えたときの文言 */
function messageFor(type: CustomFieldType): string {
	if (type === 'number') return NUMBER_MESSAGE;
	if (type === 'date') return DATE_MESSAGE;
	if (type === 'textarea') return '10,000文字以内で入力してください';
	if (hasItems(type)) return ITEM_MESSAGE;
	return '255文字以内で、改行なしで入力してください';
}

/**
 * 課題の値から、この種別の課題に出すものだけを defs の順で返す。
 * 属性がない・出さない属性・消した選択肢は落とし、複数の値は選択肢の順にし、空になったキーも落とす
 */
export function visibleCustomValues(
	defs: CustomFieldDef[],
	typeId: string | null,
	values: CustomValues
): CustomValues {
	const out: CustomValues = {};
	for (const def of defs) {
		const v = values[def.id];
		if (v === undefined || !appliesTo(def, typeId)) continue;
		if (hasItems(def.type)) {
			const ids = inItemOrder(def, Array.isArray(v) ? v : [String(v)]);
			if (ids.length === 0) continue;
			out[def.id] = isMulti(def.type) ? ids : ids[0];
		} else if (v !== '' && !(Array.isArray(v) && v.length === 0)) {
			out[def.id] = v;
		}
	}
	return out;
}

/**
 * 種別は見ずに、消した属性・消した選択肢の値だけを落とす（画面に送る値。
 * 種別の変更で出る属性の値を、保存前に見せるため種別では落とさない）
 */
export function existingCustomValues(defs: CustomFieldDef[], values: CustomValues): CustomValues {
	const out: CustomValues = {};
	for (const def of defs) {
		const v = values[def.id];
		if (v === undefined) continue;
		if (hasItems(def.type)) {
			const ids = inItemOrder(def, Array.isArray(v) ? v : [String(v)]);
			if (ids.length === 0) continue;
			out[def.id] = isMulti(def.type) ? ids : ids[0];
		} else if (v !== '' && !(Array.isArray(v) && v.length === 0)) {
			out[def.id] = v;
		}
	}
	return out;
}

/** 選択肢の ID を名前にする（消えた選択肢は落とす） */
const itemNames = (def: CustomFieldDef, value: CustomValue): string[] => {
	const ids = inItemOrder(def, Array.isArray(value) ? value : [String(value)]);
	return ids.map((id) => def.items.find((it) => it.id === id)!.name);
};

/** 変更履歴・画面に出す文字。未設定は null */
export function customValueText(
	def: CustomFieldDef,
	value: CustomValue | undefined
): string | null {
	if (value === undefined) return null;
	if (hasItems(def.type)) {
		const names = itemNames(def, value);
		return names.length > 0 ? names.join('、') : null;
	}
	return Array.isArray(value) ? value.join('、') : String(value);
}

/** CSV のセル。選択肢は名前を「,」でつなぎ、日付は YYYY/MM/DD、未設定は空 */
export function customValueCsv(def: CustomFieldDef, value: CustomValue | undefined): string {
	if (value === undefined) return '';
	if (hasItems(def.type)) return itemNames(def, value).join(',');
	if (def.type === 'date') return String(value).replaceAll('-', '/');
	return Array.isArray(value) ? value.join(',') : String(value);
}

/** CSV のセルを値にする。読めなければ（選択肢にない名前・1,000・3h・空白だけなど）null */
export function parseCustomValueCsv(def: CustomFieldDef, cell: string): CustomValue | null {
	let raw: string | string[];
	if (hasItems(def.type)) {
		// 名前は「,」を含められないので、「,」で分けて各 trim して ID にする
		const names = isMulti(def.type) ? cell.split(',').map((s) => s.trim()) : [cell.trim()];
		const ids: string[] = [];
		for (const name of names.filter((s) => s !== '')) {
			const item = def.items.find((it) => it.name === name);
			if (!item) return null;
			ids.push(item.id);
		}
		// 単一の形式は配列を受けないので、ID 1 つの文字列にする
		raw = isMulti(def.type) ? ids : (ids[0] ?? '');
	} else if (def.type === 'date') {
		raw = toIsoDate(cell);
	} else {
		raw = cell;
	}
	const r = parseCustomValue(def, raw);
	return r.ok ? r.value : null;
}

/** 画面の FormData から属性の入力を取る。単一は `cf:<id>`、複数は `cfm:<id>`（空を除く。全部外すと []） */
export function customFieldsFromForm(fd: FormData): Record<string, string | string[]> {
	const out: Record<string, string | string[]> = {};
	for (const key of new Set(fd.keys())) {
		if (key.startsWith('cf:')) {
			const v = fd.get(key);
			if (typeof v === 'string') out[key.slice(3)] = v;
		} else if (key.startsWith('cfm:')) {
			out[key.slice(4)] = fd
				.getAll(key)
				.filter((v): v is string => typeof v === 'string' && v !== '');
		}
	}
	return out;
}

/**
 * 画面の入力（customFieldsFromForm）のうち、今の値（visibleCustomValues）から変わった属性だけを { 属性ID: 値 | null } にする。
 * その種別に出さない属性・知らない属性は、入力が残っていても（種別の変更直後は古い欄がまだ画面にある）送らない。
 * 空は null（未設定に戻す）
 */
export function changedCustomFields(
	defs: CustomFieldDef[],
	typeId: string | null,
	current: CustomValues,
	inputs: Record<string, string | string[]>
): Record<string, string | string[] | null> {
	const changed: Record<string, string | string[] | null> = {};
	for (const [id, input] of Object.entries(inputs)) {
		const def = defs.find((d) => d.id === id);
		if (!def || !appliesTo(def, typeId)) continue;
		const now = current[id];
		if (Array.isArray(input)) {
			const before = now === undefined ? [] : Array.isArray(now) ? now : [String(now)];
			if (input.length === before.length && input.every((x) => before.includes(x))) continue;
			changed[id] = input.length > 0 ? input : null;
		} else {
			const before = now === undefined ? '' : String(now);
			// 数値は書き方（1.50 と 1.5）が違っても同じ値なら変えていない
			const same =
				input === before ||
				(def.type === 'number' &&
					input.trim() !== '' &&
					before !== '' &&
					Number(input) === Number(before));
			if (same) continue;
			changed[id] = input.trim() === '' ? null : input;
		}
	}
	return changed;
}
