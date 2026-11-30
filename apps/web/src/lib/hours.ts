// 課題の予定時間・実績時間（時間単位）。画面・API の入力検証と Backlog の取り込みで共有する。
// Svelte と $lib/server を import しない（ブラウザと Node のテストからも使う）

export const HOURS_MESSAGE = '時間は0〜9999.99の数で、小数は2桁までにしてください';

/** 0〜9999.99、小数 2 桁まで。桁は文字列で見る（0.29 * 100 などの浮動小数の誤差で落とさない） */
const HOURS = /^(?:\d{1,4}(?:\.\d{1,2})?|\.\d{1,2})$/;

/** '2.5'・'.25'・'3' を数に。空・数でない・範囲外・小数 3 桁以上・指数・負は null */
export function parseHours(s: string): number | null {
	const t = s.trim();
	return HOURS.test(t) ? Number(t) : null;
}
