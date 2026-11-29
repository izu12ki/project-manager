import * as v from 'valibot';
import { command, query } from '$app/server';
import { remoteContext, runCommand, runQuery } from '#lib/server/remote-helpers.ts';
import {
	countUnread,
	listNotifications,
	markAllRead,
	markRead
} from '#lib/server/services/notifications.ts';
import { countUnreadWatches } from '#lib/server/services/watches.ts';

/**
 * サイドバーの未読数（通知とウォッチ中）。同時に呼んで、同じ読み取りの batch（DB への 1 往復）に入れる
 */
export const getUnreadCount = query(() =>
	runQuery(async () => {
		const ctx = remoteContext();
		const [notifications, watching] = await Promise.all([
			countUnread(ctx),
			countUnreadWatches(ctx)
		]);
		return { notifications, watching };
	})
);

export const getNotifications = query(() => runQuery(() => listNotifications(remoteContext())));

export const openNotification = command(v.object({ id: v.string() }), ({ id }) =>
	runCommand(async () => {
		const res = await markRead(remoteContext(), id);
		void getUnreadCount().refresh();
		void getNotifications().refresh();
		return res;
	})
);

export const readAllNotifications = command(() =>
	runCommand(async () => {
		await markAllRead(remoteContext());
		void getUnreadCount().refresh();
		void getNotifications().refresh();
	})
);
