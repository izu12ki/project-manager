/**
 * サイドバーの未読数を取り直す間隔。移動のたびに取り直すと、Workers の無料プランの 1 日のリクエスト数のうち
 * 移動ごとのリクエストの大きな割合を占めるので、1 分に 1 回までにする。
 * 他の人の操作で増えた分は最大 1 分遅れて見える
 */
export const UNREAD_REFRESH_INTERVAL_MS = 60_000;

/** 最後に件数が入った時刻（lastAt）から 1 分以上たっていれば、取り直してよい */
export function isUnreadStale(lastAt: number, now: number): boolean {
	return now - lastAt >= UNREAD_REFRESH_INTERVAL_MS;
}
