// 課題一覧のまとめて操作。ブラウザとサーバーで共有する（$lib/server と Svelte を import しない）。
// 1 回のリクエストの CPU 時間を Workers の無料プランの 10ms に収めるため、選んだ課題をブラウザから BULK_EDIT_CHUNK 件ずつ送る。

/** 1 回の操作で選べる課題の数（「条件に一致するすべて」の番号を 1 回のリクエストで取れる数） */
export const BULK_EDIT_MAX = 500;
/** 1 回のリクエストで変える課題の数 */
export const BULK_EDIT_CHUNK = 25;
/** 上限を超えたときの文言（サーバーと画面で使う） */
export const BULK_EDIT_OVER_LIMIT = '500 件を超えています。絞り込んでください';
