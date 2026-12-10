import { and, asc, isNotNull, isNull, lt } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import type { DB } from '../db';
import { inList } from '../db/limits';
import { notification } from '../db/schema';

/**
 * 保持期間（NOTIFICATION_RETENTION_DAYS）より前の通知を、通知を作る batch の最後に足す DELETE で消す。
 * cron も D1 の往復も増やさない。
 *
 * - 課題ごとの通知の ID は uuidv7（時刻順）なので、`id < その時刻の最小の uuidv7` の範囲で主キーの索引を先頭から
 *   読む。消す行のほかは読まない（created_at で引くと、全行を読むか専用の索引が要る）。
 * - 1 回に消すのは 5 行まで。落ち着いた状態では、1 回の通知で作る行と同じくらいが古くなるので追いつく。
 *   大量に溜まっていても、1 回の書き込みで増える行は 5 行だけで、少しずつ減っていく。
 * - まとめ通知（project_id あり）は分ける。opId ありの ID は derivedId（SHA-256 由来）で時刻順ではなく、
 *   ID の範囲では引けないので、created_at と部分索引 notification_project_idx で引く。
 *   order by は付けない（付けると SQLite が主キーの索引を全通知にわたって歩く。部分索引にはまとめ通知しか
 *   入っていないので、order by がなければそれだけを読み、5 件見つかった時点で止まる）。
 *   課題ごとの通知の掃除は project_id が null の行だけを対象にし、まとめ通知を ID の大小で誤って消さない。
 */
export const PRUNE_PER_WRITE = 5;

const DAY_MS = 86_400_000;

/** 時刻 ms の uuidv7 のうち、いちばん小さい文字列（先頭 48 ビットが ms、version 7、variant 8、残りは 0） */
export function uuidv7Floor(ms: number): string {
	const h = Math.max(0, Math.floor(ms)).toString(16).padStart(12, '0');
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-7000-8000-000000000000`;
}

/** 課題ごとの通知のうち、days 日より前のものを最大 PRUNE_PER_WRITE 件消す。days が 0 なら消さない（null） */
export function pruneIssueNotifications(
	db: DB,
	days: number,
	now = Date.now()
): BatchItem<'sqlite'> | null {
	if (days === 0) return null;
	const floor = uuidv7Floor(now - days * DAY_MS);
	return db.delete(notification).where(
		inList(
			notification.id,
			db
				.select({ id: notification.id })
				.from(notification)
				.where(and(lt(notification.id, floor), isNull(notification.projectId)))
				.orderBy(asc(notification.id))
				.limit(PRUNE_PER_WRITE)
		)
	);
}

/** まとめ通知のうち、days 日より前のものを最大 PRUNE_PER_WRITE 件消す。days が 0 なら消さない（null） */
export function pruneBulkNotifications(
	db: DB,
	days: number,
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
				.where(and(isNotNull(notification.projectId), lt(notification.createdAt, new Date(cutoff))))
				.limit(PRUNE_PER_WRITE)
		)
	);
}
