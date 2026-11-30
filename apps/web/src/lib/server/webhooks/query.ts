// プロジェクトの webhook の読み取り（送信に要る列）。services から import しても循環しないよう、ここは db の部品だけを使う
import type { SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { DB } from '../db';
import { webhook } from '../db/schema';

/** of はプロジェクトで絞る条件（project_id = …）。batch にも入れられる */
export function webhooksQuery(db: DB, of: (col: SQLiteColumn) => SQL) {
	return db
		.select({
			id: webhook.id,
			url: webhook.url,
			secret: webhook.secret,
			events: webhook.events,
			lastError: webhook.lastError
		})
		.from(webhook)
		.where(of(webhook.projectId));
}

export type WebhookTarget = Awaited<ReturnType<typeof webhooksQuery>>[number];
