import * as v from 'valibot';
import { HOURS_MESSAGE, parseHours } from '../hours';
import { NO_PASSWORD_KEY } from '../password-key';
import { AppError } from './errors';

export function parse<S extends v.GenericSchema>(schema: S, input: unknown): v.InferOutput<S> {
	const r = v.safeParse(schema, input);
	if (r.success) return r.output;
	const flat = v.flatten<S>(r.issues);
	const nested = (flat.nested ?? {}) as Record<string, string[]>;
	const firstFieldMessage = Object.values(nested)[0]?.[0];
	throw new AppError(
		'validation',
		flat.root?.[0] ?? firstFieldMessage ?? '入力内容を確認してください',
		nested
	);
}

export function formObject(fd: FormData): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, val] of fd.entries()) if (typeof val === 'string') out[k] = val;
	return out;
}

/** 暦にある日付か（isoDate は形式だけを見るので 2027-02-29 や 2026-04-31 も通る） */
const isCalendarDate = (s: string) => {
	const d = new Date(`${s}T00:00:00Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const DATE_MESSAGE = '日付の形式が正しくありません';

/** 'YYYY-MM-DD' の日付。'' は未設定 */
export const DateOrEmptySchema = v.union(
	[
		v.literal(''),
		v.pipe(v.string(), v.isoDate(DATE_MESSAGE), v.check(isCalendarDate, DATE_MESSAGE))
	],
	DATE_MESSAGE
);

/**
 * 予定時間・実績時間。画面のフォームは文字列、API は数で来る。'' だけが未設定（null）、
 * 読めない値（範囲外・小数 3 桁以上・空白だけなど）は HOURS_MESSAGE。
 * 空白だけを未設定にすると、API に変な値を送ったときに保存済みの値が黙って消えるので、trim しない
 */
export const HoursOrEmptySchema = v.pipe(
	v.union([v.string(), v.number()], HOURS_MESSAGE),
	v.transform((x) => (typeof x === 'number' ? String(x) : x)),
	v.check((s) => s === '' || parseHours(s) !== null, HOURS_MESSAGE),
	v.transform((s) => (s === '' ? null : parseHours(s)))
);

export function emptyToNull(s: string | undefined): string | null | undefined {
	if (s === undefined) return undefined;
	return s === '' ? null : s;
}

export const EmailSchema = v.pipe(
	v.string(),
	v.trim(),
	v.toLowerCase(),
	v.email('メールアドレスの形式が正しくありません')
);
export const NameSchema = v.pipe(
	v.string(),
	v.trim(),
	v.minLength(1, '名前を入力してください'),
	v.maxLength(50, '名前は50文字以内で入力してください')
);
/**
 * ブラウザで作ったパスワードの鍵（derivePasswordKey）。生のパスワードの長さ（10〜128 文字）はブラウザで確かめる
 */
export const PasswordKeySchema = v.pipe(
	v.string(NO_PASSWORD_KEY),
	v.regex(/^[0-9a-f]{64}$/, NO_PASSWORD_KEY)
);
