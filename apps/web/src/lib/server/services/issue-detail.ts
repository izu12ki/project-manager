import { and, asc, eq, isNull, sql, type Placeholder } from 'drizzle-orm';
import { inList } from '../db/limits';
import { alias } from 'drizzle-orm/sqlite-core';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { cachedRead } from '../db/cached-read';
import { can } from '../authz';
import { issue, notification, user, watch } from '../db/schema';
import { AppError } from '../errors';
import { customFieldsQuery, toCustomFieldDef } from './custom-fields';
import { categoriesQuery, issueTypesQuery, milestonesQuery, statusesQuery } from './issue-fields';
import type { AssigneeRef } from './issues';
import {
	cachedByKey,
	checkProjectAccess,
	ofProject,
	projectAccessRead,
	type ProjectCond
} from './project-access';
import { toUnreadCounts, unreadCountsRead } from './notifications';
import { assignableUsersRead, toAssignable } from './assignable-cache';

const parent = alias(issue, 'parent');
const reporter = alias(user, 'reporter');
const deleter = alias(user, 'deleter');
/** 担当者名の副問い合わせで開く課題（この課題と子課題）と、子課題を探すためのこの課題 */
const assigned = alias(issue, 'assigned');
const self = alias(issue, 'self');

/** 課題 1 件と、親課題・報告者・削除した人の名前 */
function issueRowQuery(db: DB, of: ProjectCond, number: number | Placeholder) {
	return db
		.select({
			issue,
			// batch では同じ名前の列が重なるので（D1 の仕様）、join した表の列には別名を付ける
			parentNumber: sql<number | null>`${parent.number}`.as('parent_number'),
			parentTitle: sql<string | null>`${parent.title}`.as('parent_title'),
			reporterName: sql<string>`${reporter.name}`.as('reporter_name'),
			deletedByName: sql<string | null>`${deleter.name}`.as('deleted_by_name')
		})
		.from(issue)
		.leftJoin(parent, eq(issue.parentId, parent.id))
		.innerJoin(reporter, eq(issue.reporterId, reporter.id))
		.leftJoin(deleter, eq(issue.deletedBy, deleter.id))
		.where(and(of(issue.projectId), eq(issue.number, number)));
}

/**
 * 子課題（番号順）。削除したものは除く。
 * 親課題は同じプロジェクトの番号で選ぶので、子課題のプロジェクトでは絞らない（絞ると SQLite はプロジェクトの索引を選び、
 * 親課題の索引 issue_parent_idx を使わずにプロジェクトの全課題を読む）
 */
function childrenQuery(db: DB, of: ProjectCond, number: number | Placeholder) {
	return db
		.select({
			id: issue.id,
			number: issue.number,
			title: issue.title,
			status: issue.status,
			assigneeIds: issue.assigneeIds
		})
		.from(issue)
		.where(
			and(
				inList(
					issue.parentId,
					db
						.select({ id: parent.id })
						.from(parent)
						.where(and(of(parent.projectId), eq(parent.number, number)))
				),
				isNull(issue.deletedAt)
			)
		)
		.orderBy(asc(issue.number));
}

/**
 * 課題と子課題（削除したものも含めてよい。名前を引くだけ）の担当者。無効化・脱退した人も含む。
 * この課題（番号の索引）と子課題（issue_parent_idx）を別々に引いて UNION ALL でつなぐ
 * （OR で 1 つの条件にすると、SQLite はプロジェクトの全課題を読む）
 */
function peopleQuery(db: DB, of: ProjectCond, number: number | Placeholder) {
	const selfId = db
		.select({ id: self.id })
		.from(self)
		.where(and(of(self.projectId), eq(self.number, number)));
	return db
		.select({ id: user.id, name: user.name, role: user.role })
		.from(user)
		.where(
			sql`${user.id} in (select j.value from ${issue} as ${assigned}, json_each(${assigned.assigneeIds}) as j
					where ${of(assigned.projectId)} and ${assigned.number} = ${number}
				union all
				select j.value from ${issue} as ${assigned}, json_each(${assigned.assigneeIds}) as j
					where ${assigned.parentId} in ${selfId})`
		);
}

/** 自分がこの課題をウォッチしているか（行があれば 1 行） */
function watchingQuery(
	db: DB,
	of: ProjectCond,
	number: number | Placeholder,
	actorId: string | Placeholder
) {
	return db
		.select({ unread: watch.unread })
		.from(watch)
		.where(
			and(
				eq(watch.userId, actorId),
				inList(
					watch.issueId,
					db
						.select({ id: self.id })
						.from(self)
						.where(and(of(self.projectId), eq(self.number, number)))
				)
			)
		);
}

/** この課題に自分宛ての未読の通知があるか（あれば 1 行）。部分索引 notification_user_issue_unread_idx で引く */
function unreadNotificationQuery(
	db: DB,
	of: ProjectCond,
	number: number | Placeholder,
	actorId: string | Placeholder
) {
	return db
		.select({ unread: sql<number>`1`.as('unread_notification') })
		.from(notification)
		.where(
			and(
				eq(notification.userId, actorId),
				inList(
					notification.issueId,
					db
						.select({ id: self.id })
						.from(self)
						.where(and(of(self.projectId), eq(self.number, number)))
				),
				isNull(notification.readAt)
			)
		)
		.limit(1);
}

// 組み立てを使い回す（db/cached-read.ts）
const byKeyAndNumber = <Q>(query: (db: DB, of: ProjectCond, number: Placeholder) => Q) => {
	const read = cachedRead(['key', 'number'], (db, p) => query(db, ofProject(db, p.key), p.number));
	return (db: DB, key: string, number: number) => read(db, { key, number });
};
/** 課題 1 件と、親課題・報告者・削除した人の名前。ctx.readBatch 用。課題の更新（issue-input.ts）でも使う */
export const issueRowRead = byKeyAndNumber(issueRowQuery);
const childrenOf = byKeyAndNumber(childrenQuery);
const peopleOf = byKeyAndNumber(peopleQuery);
const watchingRead = cachedRead(['key', 'number', 'actorId'], (db, p) =>
	watchingQuery(db, ofProject(db, p.key), p.number, p.actorId)
);
const unreadNotificationRead = cachedRead(['key', 'number', 'actorId'], (db, p) =>
	unreadNotificationQuery(db, ofProject(db, p.key), p.number, p.actorId)
);
const statusesOf = cachedByKey(statusesQuery);
const issueTypesOf = cachedByKey(issueTypesQuery);
const categoriesOf = cachedByKey(categoriesQuery);
const milestonesOf = cachedByKey(milestonesQuery);
const customFieldsOf = cachedByKey(customFieldsQuery);

/**
 * 課題の詳細画面に要る行をまとめて引く。
 * DB（D1）への 1 往復ごとに待ち時間と CPU 時間がかかるので、プロジェクトの ID を待たずに引けるよう
 * プロジェクトキーの副問い合わせで絞り、1 回の batch（1 往復）で送る。担当者名も、課題と子課題の
 * assignee_ids を副問い合わせで開いて同じ batch で引く。
 */
export async function getIssueDetailRows(ctx: AppContext, key: string, number: number) {
	const { db } = ctx;
	const [
		access,
		issueRows,
		children,
		assignableRows,
		statuses,
		issueTypes,
		categories,
		milestones,
		people,
		watching,
		customFields,
		unreadNotification,
		[counts]
	] = await ctx.readBatch([
		projectAccessRead(ctx, key),
		issueRowRead(db, key, number),
		childrenOf(db, key, number),
		assignableUsersRead(db, key),
		statusesOf(db, key),
		issueTypesOf(db, key),
		categoriesOf(db, key),
		milestonesOf(db, key),
		peopleOf(db, key, number),
		watchingRead(db, { key, number, actorId: ctx.actor.id }),
		customFieldsOf(db, key),
		unreadNotificationRead(db, { key, number, actorId: ctx.actor.id }),
		unreadCountsRead(db, { actorId: ctx.actor.id })
	]);

	const project = checkProjectAccess(ctx, access);
	const assignable = toAssignable(assignableRows);
	const [row] = issueRows;
	if (!row) throw new AppError('not_found', '課題が見つかりません');

	// 課題と子課題の担当者の名前。無効化・脱退した人も、担当のままなら名前を出す
	const byId = new Map(people.map((u) => [u.id, u]));
	const named = (assigneeIds: string[]): AssigneeRef[] =>
		assigneeIds.flatMap((id) => {
			const u = byId.get(id);
			return u ? [{ id, name: u.name }] : [];
		});

	// 無効化・脱退した人が担当のままなら、選択肢に残して外せるようにする
	const assignees = [
		...assignable.map((u) => ({ ...u, disabled: false })),
		...row.issue.assigneeIds.flatMap((id) => {
			const u = byId.get(id);
			return u && !assignable.some((a) => a.id === id) ? [{ ...u, disabled: true }] : [];
		})
	];

	return {
		project,
		issue: {
			...row.issue,
			assignees: named(row.issue.assigneeIds),
			parent:
				row.parentNumber === null ? null : { number: row.parentNumber, title: row.parentTitle! },
			reporterName: row.reporterName,
			deletedByName: row.deletedByName
		},
		children: children.map((c) => ({ ...c, assignees: named(c.assigneeIds) })),
		assignees,
		statuses,
		issueTypes,
		categories,
		milestones,
		customFields: customFields.map(toCustomFieldDef),
		/** 自分がこの課題をウォッチしているか */
		watching: watching.length > 0,
		/**
		 * 開いたときに既読にするものがあるか（この課題の自分宛ての未読の通知か、自分のウォッチの未読）。
		 * 閲覧者は既読にできないので常に false（画面は既読のリクエストを送らない）
		 */
		unread:
			can(ctx.actor, 'notification:read') &&
			(unreadNotification.length > 0 || watching.some((w) => w.unread)),
		/** サイドバーの未読数。既読にするものがないときは、画面はこれでサイドバーを更新する（取り直さない） */
		unreadCounts: toUnreadCounts(counts)
	};
}
