import { and, asc, eq, isNull, lt, or } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import type { DB } from '../db';
import { inList } from '../db/limits';
import { notification } from '../db/schema';

/**
 * 保持期間（NOTIFICATION_RETENTION_DAYS）より前の通知を、通知を作る batch の最後に足す DELETE で消す。
 * cron も D1 の往復も増やさない。
 *
 * - 課題ごとの通知の ID は uuidv7（時刻順）なので、`id < その時刻の最小の uuidv7` の範囲で主キーの索引を先頭から
 *   読む。範囲の中は古い行だけなので、消す行のほかはほとんど読まない（created_at で引くと、全行を読むか専用の索引が要る）。
 *   範囲の中にある古いまとめ通知（API の opId なしは uuidv7 の ID）も、通りがかりに消す。消さないと、古いまとめ通知が
 *   範囲の先頭に残り、課題ごとの通知のたびに読まれ続ける。画面のまとめて操作の通知の ID は f で始まり範囲に入らない
 *   （index.ts の bulkNotificationId）。それより前に作った ID（SHA-256 由来で時刻順でない）が範囲にあっても、
 *   新しいものは created_at で残す。
 * - 1 回に消す行数の上限は max(PRUNE_PER_WRITE, この batch で作る行数 W)。作るのと同じ数以上を消すので、
 *   保持期間を過ぎていく通知に追いつき、古い通知が溜まり続けない。
 *   すでに溜まっている古い通知（更新した直後など）は、1 回の書き込みで max(5, W) − W 行ほどしか減らない
 *   （W が 5 以上の書き込みでは減らない）。減るまでは、いつもより消す行の分だけ書き込みが多い
 *   （消す 1 件につき 1 行。未読なら未読数の行も書くので 2 行）。
 * - まとめ通知（project_id あり）は ID の範囲では引けないので、書き込むプロジェクトの分だけを部分索引
 *   notification_project_idx (project_id, created_at) の範囲 `project_id = ? and created_at < ?` で引く。
 *   範囲の中は消す行だけなので、読むのはほぼ消す行数で、残るまとめ通知の数によらない（プロジェクトで絞らずに
 *   created_at で引くと、古い行が上限より少ないたびに、全プロジェクトの残るまとめ通知をすべて読む）。
 *   課題ごとの通知を作るときも、その課題のプロジェクトの分をこの範囲で消す（written は 0 で、最大 PRUNE_PER_WRITE 件）。
 *   ほかのプロジェクトの古いまとめ通知は、そのプロジェクトの次の通知（課題ごと・まとめ。ID が uuidv7 なら上の範囲でも）で消える。
 *   まとめて操作をしなくなったプロジェクトでも、課題ごとの通知があれば消えていく。
 */
export const PRUNE_PER_WRITE = 5;

const DAY_MS = 86_400_000;

/** 時刻 ms の uuidv7 のうち、いちばん小さい文字列（先頭 48 ビットが ms、version 7、variant 8、残りは 0） */
export function uuidv7Floor(ms: number): string {
	const h = Math.max(0, Math.floor(ms)).toString(16).padStart(12, '0');
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-7000-8000-000000000000`;
}

/** days 日より前の通知（課題ごと・まとめ）を、ID の順に最大 max(PRUNE_PER_WRITE, written) 件消す。days が 0 なら消さない（null） */
export function pruneIssueNotifications(
	db: DB,
	days: number,
	/** この batch で作る通知の行数 */
	written: number,
	now = Date.now()
): BatchItem<'sqlite'> | null {
	if (days === 0) return null;
	const cutoff = now - days * DAY_MS;
	const floor = uuidv7Floor(cutoff);
	return db.delete(notification).where(
		inList(
			notification.id,
			db
				.select({ id: notification.id })
				.from(notification)
				.where(
					and(
						lt(notification.id, floor),
						or(isNull(notification.projectId), lt(notification.createdAt, new Date(cutoff)))
					)
				)
				.orderBy(asc(notification.id))
				.limit(Math.max(PRUNE_PER_WRITE, written))
		)
	);
}

/**
 * プロジェクト projectId のまとめ通知のうち、days 日より前のものを古い順に最大 max(PRUNE_PER_WRITE, written) 件消す。
 * days が 0 なら消さない（null）
 */
export function pruneBulkNotifications(
	db: DB,
	projectId: string,
	days: number,
	/** この batch で作る通知の行数 */
	written: number,
	now = Date.now()
): BatchItem<'sqlite'> | null {
	if (days === 0) return null;
	const cutoff = now - days * DAY_MS;
	return db.delete(notification).where(
		inList(
			notification.id,
			db
				.select({ id: notification.id })
				.from(notification)
				.where(
					and(eq(notification.projectId, projectId), lt(notification.createdAt, new Date(cutoff)))
				)
				.orderBy(asc(notification.createdAt))
				.limit(Math.max(PRUNE_PER_WRITE, written))
		)
	);
}
