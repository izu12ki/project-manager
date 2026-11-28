// ウォッチの未読（db/schema.ts の watch）。課題を書き込む services（issues・comments・issue-bulk）からも使うので、
// watches.ts（issues.ts を使う）とは分ける
import { and, eq, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { inList } from '../db/limits';
import { watch } from '../db/schema';

/** 未読のウォッチの条件。部分索引 watch_unread_idx を使えるよう、リテラルで書く（バインド変数にしない） */
export const isUnread = sql`${watch.unread} = 1`;

/**
 * 自分で課題を書き込んだとき、自分のウォッチを既読に戻す文。課題を書き込む batch の最後に入れる
 * （同じ batch の文は順に実行されるので、トリガーが立てた未読を外せる）
 */
export function clearOwnWatchUnread(ctx: AppContext, issueIds: string[]) {
	return ctx.db
		.update(watch)
		.set({ unread: false })
		.where(and(eq(watch.userId, ctx.actor.id), inList(watch.issueId, issueIds), isUnread));
}
