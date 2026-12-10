import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createTestDb } from '../test-utils';

async function plan(query: string): Promise<string> {
	const db = await createTestDb();
	const rows = await db.all<{ detail: string }>(sql.raw(`EXPLAIN QUERY PLAN ${query}`));
	return rows.map((r) => r.detail).join('\n');
}

describe('通知の索引', () => {
	it('通知の索引は 3 つと主キー', async () => {
		const db = await createTestDb();
		const rows = await db.all<{ name: string }>(
			sql.raw(
				"select name from sqlite_master where type = 'index' and tbl_name = 'notification' order by name"
			)
		);
		expect(rows.map((r) => r.name)).toEqual([
			'notification_project_idx',
			'notification_user_created_idx',
			'notification_user_issue_unread_idx',
			'sqlite_autoindex_notification_1'
		]);
	});

	it('未読を引く文は未読の部分索引を使う', async () => {
		const queries = [
			"update notification set read_at = 1 where user_id = 'u' and read_at is null",
			"update notification set read_at = 1 where user_id = 'u' and read_at is null and (project_id = 'p' or (select project_id from issue where id = notification.issue_id) = 'p')",
			"update notification set read_at = 1 where user_id = 'u' and issue_id = 'i' and read_at is null"
		];
		for (const q of queries) {
			expect(await plan(q)).toContain('notification_user_issue_unread_idx');
		}
	});

	it('プロジェクトの削除で消す通知は部分索引で引く', async () => {
		expect(await plan("delete from notification where project_id = 'p'")).toContain(
			'notification_project_idx (project_id=?)'
		);
	});

	it('まとめ通知の部分索引は (project_id, created_at)', async () => {
		const db = await createTestDb();
		const cols = await db.all<{ name: string }>(
			sql.raw("select name from pragma_index_info('notification_project_idx') order by seqno")
		);
		expect(cols.map((c) => c.name)).toEqual(['project_id', 'created_at']);
	});

	it('通知の一覧は作成日時の索引で引く', async () => {
		expect(
			await plan(
				"select id from notification where user_id = 'u' order by created_at desc limit 50"
			)
		).toContain('notification_user_created_idx');
	});
});
