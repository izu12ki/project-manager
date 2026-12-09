/**
 * 画面が読む担当者の候補（無効化されていない参加者と管理者）。参加者を全員読む代わりに、トリガーが保つ
 * project_assignable の 1 行（db/schema.ts の projectAssignable）を読むので、D1 の読み取りが参加者の数によらない。
 * 担当者の検証・変更履歴の名前・通知の受け取り手など、書き込みの判断は元の表を読む（assignableUsersQuery・
 * assignableAmongQuery）。この行がもし古くなっても、画面の候補が古く見えるだけになる
 */
import { sql } from 'drizzle-orm';
import type { DB } from '../db';
import { project, projectAssignable } from '../db/schema';
import { cachedByKey, type ProjectCond } from './project-access';
import { assignableUsersQuery } from './projects';

export type AssignableUser = { id: string; name: string };

/**
 * プロジェクトの候補の JSON（名前・ID の順）を 1 行で返す。readBatch に入れられる。
 * 行がないとき（トリガーの漏れなど）だけ、同じ文の中で元の表から作る（coalesce は前の値があれば後ろを評価しない）
 */
export function assignableCacheQuery(db: DB, of: ProjectCond) {
	const live = assignableUsersQuery(db, of);
	return db
		.select({
			users: sql<string>`coalesce(
				(select ${projectAssignable.users} from ${projectAssignable} where ${projectAssignable.projectId} = ${project.id}),
				(select json_group_array(json_object('id', c.id, 'name', c.name) order by c.name, c.id) from ${live} c)
			)`
		})
		.from(project)
		.where(of(project.id));
}

/** 組み立てを使い回す（db/cached-read.ts） */
export const assignableUsersRead = cachedByKey(assignableCacheQuery);

/** assignableCacheQuery の行を候補の配列にする。プロジェクトがなければ空 */
export function toAssignable(rows: { users: string }[]): AssignableUser[] {
	return rows[0] ? (JSON.parse(rows[0].users) as AssignableUser[]) : [];
}
