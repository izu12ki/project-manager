import { DEFAULT_STATUSES } from './labels';

/**
 * カンバンの各列に最初に出すカードの数と、下へスクロールしたときに足す数。完了の列は最近完了にしたもの
 * （position の大きい方）から、それ以外の列は上（position の小さい方）から出す
 */
export const BOARD_PAGE_SIZE = 25;
/** 1 列に読み込めるカードの数の上限。超える分は課題一覧で見る（1 回の表示の CPU 時間を抑える） */
export const BOARD_COLUMN_MAX = 500;
/**
 * 1 つのプロジェクトに置けるステータスの数。カンバンのカードの文は、読み込む数を変えた既定以外の列ごとに
 * 変数が増える（マイルストーンで絞ると 21 + 4 × 列の数）ので、D1 の 100 個に収まる数にする。
 * 読み込む数を変えられる既定以外の列も、この数まで（services/issues.ts の customLimits・canRaiseLimit）
 */
export const PROJECT_STATUS_MAX = 16;
export const STATUS_MAX_MESSAGE = `ステータスは1つのプロジェクトに${PROJECT_STATUS_MAX}個までです`;

/** 列（ステータスのキー）ごとに読み込むカードの数。書いていない列は BOARD_PAGE_SIZE */
export type BoardLimits = Record<string, number>;

const DEFAULTS: ReadonlySet<string> = new Set(DEFAULT_STATUSES);

/** 既定のステータスか（その列の文は最初からあるので、読み込む数を変えても変数が増えない） */
export const isDefaultStatus = (status: string): boolean => DEFAULTS.has(status);

/**
 * その列の読み込む数を増やせるか。既定以外の列は、数を変えた列が PROJECT_STATUS_MAX 個に達したら、
 * それ以外の列は増やせない（サーバーが無視する）。上限より前にステータスを多く作ったプロジェクトで起きる
 */
export function canRaiseLimit(limits: BoardLimits, status: string): boolean {
	if (isDefaultStatus(status) || (limits[status] ?? BOARD_PAGE_SIZE) !== BOARD_PAGE_SIZE)
		return true;
	const raised = Object.entries(limits).filter(
		([s, n]) => n !== BOARD_PAGE_SIZE && !isDefaultStatus(s)
	).length;
	return raised < PROJECT_STATUS_MAX;
}
