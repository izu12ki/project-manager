// 重い操作を使えるロールの設定（管理 → 設定）。画面とサーバーの両方で使う型・既定値・文言
// （判定は server/authz.ts の canHeavy、読み書きは server/services/instance-settings.ts）

/**
 * 1 回で多くを読み書きする操作。Workers の無料プランの 1 日の上限に届きやすいので、使えるロールを管理者が選ぶ。
 * api は API キーの発行と、発行済みのキーでの呼び出し（キーは持ち主の権限の範囲で動く）。
 * export は課題一覧の CSV 出力、bulkEdit は課題一覧のまとめて操作
 */
export type HeavyOp = 'api' | 'export' | 'bulkEdit';
/** その操作を使える最も低いロール（閲覧者はどの設定でも使えない） */
export type MinRole = 'admin' | 'member' | 'guest';
export type HeavyOpsPolicy = Record<HeavyOp, MinRole>;

/** 設定がないときの値。設定を足す前の動作と同じ */
export const DEFAULT_HEAVY_OPS_POLICY: HeavyOpsPolicy = {
	api: 'guest',
	export: 'member',
	bulkEdit: 'guest'
};

/** API が絞られた人の、発行済みのキーでの呼び出しへの応答（403） */
export const API_KEY_REFUSED_MESSAGE = '管理者が API キーの利用を限っています';

/** API が絞られた人のアカウント設定に出す説明（キーの作成を断ったときも同じ文言） */
export const API_KEY_RESTRICTED_NOTE =
	'管理者が API キーを使えるロールを限っているため、新しいキーは作れません';

/** API が絞られた人に、発行済みのキーがあるときだけ続けて出す説明 */
export const API_KEY_RESTRICTED_EXISTING_NOTE = '今あるキーも使えません（無効化はできます）';
