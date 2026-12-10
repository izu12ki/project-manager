import * as v from 'valibot';
import { command, query } from '$app/server';
import { remoteContext, runCommand, runQuery } from '#lib/server/remote-helpers.ts';
import {
	listNotifications,
	markAllRead,
	markRead,
	unreadCounts
} from '#lib/server/services/notifications.ts';

/** サイドバーの未読数（通知とウォッチ中）。トリガーが保つ 1 行を読む（services/notifications.ts の unreadCounts） */
export const getUnreadCount = query(() => runQuery(() => unreadCounts(remoteContext())));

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
