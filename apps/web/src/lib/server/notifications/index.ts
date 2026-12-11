import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { inList, insertChunks } from '../db/limits';
import { uuidv7 } from 'uuidv7';
import { extractMentionIds } from '#lib/mentions.ts';
import type { Priority, StatusDef } from '#lib/labels.ts';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { derivedId } from '../derived-id';
import { comment, issue, notification, user, userIntegration } from '../db/schema';
import type { MailMessage } from '../mailer';
import { assignableAmongQuery, idsFromJson, participantIdsSql } from '../services/involved-users';
import { listStatusesOf } from '../services/issue-fields';
import { byProjectId } from '../services/project-access';
import { listAssignableUsers } from '../services/projects';
import {
	bulkDirectMessage,
	channelConfig,
	providers,
	toDirectMessage,
	type ChannelConfig,
	type DirectMessage,
	type DmSource
} from './channels';
import {
	EMAIL_NOTIFICATION_TYPES,
	MAX_NOTIFICATION_MAILS,
	NOTIFICATION_MAIL_INTERVAL_MS,
	notificationMail
} from './email';
import type { BulkNotifyInput, IssueEvent, NotifyInput } from './events';
import { pruneBulkNotifications, pruneIssueNotifications } from './retention';
import { planNotifications, type Change, type PlannedNotification } from './recipients';

export type { BulkNotifyInput, IssueEvent, NotifyInput } from './events';

/** イベントでメンションが増えた人（受信可否で絞る前） */
export function addedMentions(e: IssueEvent): string[] {
	switch (e.kind) {
		case 'issue_created':
			return extractMentionIds(e.description);
		case 'commented':
			return extractMentionIds(e.body);
		case 'mentions_added': {
			const before = new Set(extractMentionIds(e.before));
			return extractMentionIds(e.after).filter((id) => !before.has(id));
		}
		default:
			return [];
	}
}

/** イベントで通知の候補になる人（担当になった人・メンションが増えた人。受信可否で絞る前）を重複なく */
export function eventUserIds(events: IssueEvent[]): string[] {
	const ids = events.flatMap((e) => [
		...(e.kind === 'issue_created' || e.kind === 'assignees_added' ? e.assigneeIds : []),
		...addedMentions(e)
	]);
	return [...new Set(ids)];
}

function toChanges(e: IssueEvent): Change[] {
	const mentioned = (commentId: string | null): Change[] => {
		const userIds = addedMentions(e);
		return userIds.length ? [{ kind: 'mentioned', userIds, commentId }] : [];
	};
	switch (e.kind) {
		case 'issue_created':
			return [
				...(e.assigneeIds.length
					? [{ kind: 'assigned', assigneeIds: e.assigneeIds } as const]
					: []),
				...mentioned(null)
			];
		case 'assignees_added':
			return [{ kind: 'assigned', assigneeIds: e.assigneeIds }];
		case 'status_changed':
			return [{ kind: 'status_changed', from: e.from, to: e.to }];
		case 'commented':
			return [{ kind: 'commented', commentId: e.commentId }, ...mentioned(e.commentId)];
		case 'mentions_added':
			return mentioned(e.commentId);
	}
}

/**
 * 受信者の計算と DM に要る事実。起票・更新では書き込みの前に読んだ行から作って notify に渡す（loadFacts の往復を省く）
 */
export interface NotifyFacts {
	participants: { reporterId: string; assigneeIds: string[]; commenterIds: string[] };
	/**
	 * 通知を受け取れる人（無効化を除く admin + 参加者）の id → 名前。少なくとも、受信者の候補
	 * （participants と、イベントで担当・メンションされた人）を含む
	 */
	names: Map<string, string>;
	priority: Priority;
	/** プロジェクトのステータス（Slack の DM の表示に使う）。なければ要るときに読む */
	statuses?: StatusDef[];
}

/**
 * 受信者計算と DM に必要な事実を 1 回の往復（並列）で読む。受信できるかは、受信者の候補（課題の関係者と、
 * イベントで担当・メンションされた人）だけを読む（参加者の全員は読まない）
 */
async function loadFacts(db: DB, input: NotifyInput): Promise<NotifyFacts> {
	const [[cur], commenters, receivers] = await Promise.all([
		db
			.select({
				reporterId: issue.reporterId,
				assigneeIds: issue.assigneeIds,
				priority: issue.priority
			})
			.from(issue)
			.where(eq(issue.id, input.issue.id)),
		db
			.selectDistinct({ id: comment.authorId })
			.from(comment)
			.where(eq(comment.issueId, input.issue.id)),
		assignableAmongQuery(db, byProjectId(input.project.id), [
			idsFromJson(JSON.stringify(eventUserIds(input.events))),
			participantIdsSql(input.issue.id)
		])
	]);
	return {
		participants: {
			reporterId: cur.reporterId,
			assigneeIds: cur.assigneeIds,
			commenterIds: commenters.map((c) => c.id)
		},
		names: new Map(receivers.map((u) => [u.id, u.name])),
		priority: cur.priority
	};
}

/**
 * Slack をオンにしている受信者の連携先（トークン未設定・該当者なしなら null）と、メールで受け取る人
 * （メールの通知をオフにした人・無効化された人を除く）のアドレス。両方要るときも 1 往復で読む
 */
async function externalTargets(ctx: AppContext, slackUserIds: string[], mailUserIds: string[]) {
	const cfg = channelConfig(ctx, 'slack');
	const [links, mailUsers] = await Promise.all([
		cfg && slackUserIds.length > 0
			? ctx
					.readBatch([
						ctx.db
							.select({ userId: userIntegration.userId, externalId: userIntegration.externalId })
							.from(userIntegration)
							.where(
								and(
									eq(userIntegration.provider, 'slack'),
									inList(userIntegration.userId, slackUserIds)
								)
							)
					])
					.then(([rows]) => rows)
			: [],
		mailUserIds.length > 0
			? ctx
					.readBatch([
						ctx.db
							.select({ id: user.id, email: user.email })
							.from(user)
							.where(
								and(
									inList(user.id, mailUserIds),
									eq(user.emailNotifications, true),
									isNull(user.disabledAt)
								)
							)
					])
					.then(([rows]) => rows)
			: []
	]);
	return { target: cfg && links.length > 0 ? { cfg, links } : null, mailUsers };
}

/** 通知メールをレスポンス後に 1 通ずつ間隔を空けて送る。失敗はログだけ（宛先は userId で残す） */
function sendMailsLater(ctx: AppContext, mails: { userId: string; mail: MailMessage }[]): void {
	if (mails.length === 0) return;
	if (mails.length > MAX_NOTIFICATION_MAILS) {
		console.error(
			`[mail] notification: ${mails.length - MAX_NOTIFICATION_MAILS} mails skipped (over ${MAX_NOTIFICATION_MAILS} per request)`
		);
	}
	ctx.waitUntil(
		(async () => {
			for (const [i, { userId, mail }] of mails.slice(0, MAX_NOTIFICATION_MAILS).entries()) {
				if (i > 0) await new Promise((r) => setTimeout(r, NOTIFICATION_MAIL_INTERVAL_MS));
				try {
					await ctx.mailer.send(mail);
				} catch (e) {
					console.error(`[mail] notification ${userId} failed`, e);
				}
			}
		})()
	);
}

/** 1 通をレスポンス後に送る。失敗はログだけ */
function sendLater(
	ctx: AppContext,
	cfg: ChannelConfig,
	link: { userId: string; externalId: string },
	m: DirectMessage
): void {
	ctx.waitUntil(
		providers.slack.send(cfg, link.externalId, m).then((r) => {
			if (!r.ok) console.error(`[dm] slack ${link.userId}: ${r.error}`);
		})
	);
}

/** Slack をオンにしている受信者に DM を、担当・メンションの受信者にメールを送る。送信はレスポンス後に行う */
async function sendExternal(
	ctx: AppContext,
	input: NotifyInput,
	facts: NotifyFacts,
	planned: PlannedNotification[]
): Promise<void> {
	const { target, mailUsers } = await externalTargets(
		ctx,
		planned.map((n) => n.userId),
		planned.filter((n) => EMAIL_NOTIFICATION_TYPES.has(n.type)).map((n) => n.userId)
	);
	if (!target && mailUsers.length === 0) return;
	// ステータス名は Slack の DM にだけ使う（ステータスの変更はメールで送らない）
	const statuses =
		target && planned.some((n) => n.type === 'status_changed')
			? (facts.statuses ?? (await listStatusesOf(ctx.db, input.project.id)))
			: [];
	const byUser = new Map(planned.map((n) => [n.userId, n]));
	const src: DmSource = {
		baseUrl: ctx.baseUrl,
		projectKey: input.project.key,
		issue: { number: input.issue.number, title: input.issue.title, priority: facts.priority },
		actorName: ctx.actor.name,
		events: input.events,
		statuses
	};
	if (target) {
		for (const l of target.links)
			sendLater(ctx, target.cfg, l, toDirectMessage(src, byUser.get(l.userId)!));
	}
	const accountUrl = `${ctx.baseUrl}/account`;
	sendMailsLater(
		ctx,
		mailUsers.map((u) => ({
			userId: u.id,
			mail: notificationMail(u.email, toDirectMessage(src, byUser.get(u.id)!), accountUrl)
		}))
	);
}

/**
 * 更新が確定した後に呼ぶ。失敗しても元の操作には影響させない。
 * facts を渡せば受信者の計算に要る行を読み直さない（更新後の担当者・優先度で作ること）
 */
export async function notify(
	ctx: AppContext,
	input: NotifyInput,
	known?: NotifyFacts
): Promise<void> {
	try {
		const facts = known ?? (await loadFacts(ctx.db, input));
		const planned = planNotifications({
			actorId: ctx.actor.id,
			participants: facts.participants,
			changes: input.events.flatMap(toChanges),
			canReceive: (id) => facts.names.has(id)
		});
		if (planned.length > 0) {
			const [first, ...rest] = insertChunks(
				notification,
				planned.map((n) => ({
					id: uuidv7(),
					actorId: ctx.actor.id,
					issueId: input.issue.id,
					...n
				}))
			).map((part) => ctx.db.insert(notification).values(part));
			// まとめ通知は作らないが、このプロジェクトの古いまとめ通知も消す。まとめて操作をしなくなった
			// プロジェクトに、最後の保持期間分のまとめ通知が残らないように（retention.ts）
			const prunes = [
				pruneIssueNotifications(ctx.db, ctx.notificationRetentionDays, planned.length),
				pruneBulkNotifications(ctx.db, input.project.id, ctx.notificationRetentionDays, 0)
			].filter((q) => q !== null);
			await ctx.db.batch([first, ...rest, ...prunes]);
		}
		await sendExternal(ctx, input, facts, planned);
	} catch (e) {
		console.error('[notify] failed', e);
	}
}

/** まとめ通知の受信者ごとの集計 */
export type BulkType = 'bulk_assigned' | 'bulk_mentioned' | 'bulk_updated';

interface BulkRow {
	userId: string;
	type: BulkType;
	count: number;
}

interface BulkTally {
	assigned: number;
	mentioned: number;
	notified: number;
}

/**
 * 一括 API・画面のまとめて操作の更新が確定した後に呼ぶ。課題ごとに planNotifications を適用し、
 * 受信者ごとに 1 件のまとめ通知（アプリ内 + Slack DM・メール）にする。opId があれば同じ操作の通知を 1 件にまとめる
 * （upsertOperationRows）。失敗しても元の操作には影響させない
 */
export async function notifyBulk(ctx: AppContext, input: BulkNotifyInput): Promise<void> {
	try {
		const items = input.items.filter((it) => it.events.length > 0);
		if (items.length === 0) return;
		const { participants, receiverIds: names } =
			input.preloaded ??
			(await loadBulkParticipants(
				ctx,
				input.project.id,
				items.map((it) => it.issue.id)
			));
		const tally = new Map<string, BulkTally>();
		for (const it of items) {
			const cur = participants.get(it.issue.id);
			if (!cur) continue;
			const planned = planNotifications({
				actorId: ctx.actor.id,
				participants: cur,
				changes: it.events.flatMap(toChanges),
				canReceive: (id) => names.has(id)
			});
			for (const n of planned) {
				const t = tally.get(n.userId) ?? { assigned: 0, mentioned: 0, notified: 0 };
				t.notified++;
				if (n.type === 'assigned') t.assigned++;
				else if (n.type === 'mentioned') t.mentioned++;
				tally.set(n.userId, t);
			}
		}
		if (tally.size === 0) return;
		// 1 件の通知と同じ優先度（担当 > メンション > その他）で理由を 1 つ選ぶ
		const rows: BulkRow[] = [...tally].map(([userId, t]) =>
			t.assigned > 0
				? { userId, type: 'bulk_assigned', count: t.assigned }
				: t.mentioned > 0
					? { userId, type: 'bulk_mentioned', count: t.mentioned }
					: { userId, type: 'bulk_updated', count: t.notified }
		);
		if (input.opId === undefined) {
			const [first, ...rest] = insertChunks(
				notification,
				rows.map((r) => ({
					id: uuidv7(),
					actorId: ctx.actor.id,
					projectId: input.project.id,
					...r
				}))
			).map((part) => ctx.db.insert(notification).values(part));
			const prune = pruneBulkNotifications(
				ctx.db,
				input.project.id,
				ctx.notificationRetentionDays,
				rows.length
			);
			await ctx.db.batch([first, ...rest, ...(prune ? [prune] : [])]);
			await sendBulkExternal(ctx, input.project, rows);
			return;
		}
		await upsertOperationRows(ctx, input.project, input.opId, rows);
	} catch (e) {
		console.error('[notify] bulk failed', e);
	}
}

/** 書き込みの後の、課題ごとの受け取り手と、通知を受け取れる人（プロジェクトの担当可能な人） */
async function loadBulkParticipants(
	ctx: AppContext,
	projectId: string,
	ids: string[]
): Promise<NonNullable<BulkNotifyInput['preloaded']>> {
	const [issues, commenters, receivers] = await Promise.all([
		ctx.db
			.select({ id: issue.id, reporterId: issue.reporterId, assigneeIds: issue.assigneeIds })
			.from(issue)
			.where(inList(issue.id, ids)),
		ctx.db
			.selectDistinct({ issueId: comment.issueId, id: comment.authorId })
			.from(comment)
			.where(inList(comment.issueId, ids)),
		listAssignableUsers(ctx.db, projectId)
	]);
	return {
		participants: new Map(
			issues.map((i) => [
				i.id,
				{
					reporterId: i.reporterId,
					assigneeIds: i.assigneeIds,
					commenterIds: commenters.filter((c) => c.issueId === i.id).map((c) => c.id)
				}
			])
		),
		receiverIds: new Set(receivers.map((u) => u.id))
	};
}

/** まとめ通知の理由の強さ（担当 > メンション > その他） */
const rankSql = (col: SQL | typeof notification.type) =>
	sql`(case ${col} when 'bulk_assigned' then 3 when 'bulk_mentioned' then 2 else 1 end)`;

/**
 * 画面のまとめて操作（opId あり）の通知の ID。操作と受け取る人から決める（送り直しても同じ行）。
 * 先頭の 16 進 1 桁を f にして、どの uuidv7（今の時刻では先頭が 0）よりも大きくする。課題ごとの通知の削除は
 * `id < その時刻の最小の uuidv7` の範囲を読むので（retention.ts）、その範囲に入って毎回読まれることがない
 */
async function bulkNotificationId(opId: string, userId: string): Promise<string> {
	return `f${(await derivedId('bulk-notification', opId, userId)).slice(1)}`;
}

/**
 * 画面のまとめて操作（opId あり）の通知。行の ID を操作と受け取る人から決め、2 回目以降のリクエストでは同じ行に
 * 足す: 強い理由なら型と件数を置き換え、同じ理由なら件数を足し、弱い理由なら変えない（足したら未読に戻す）。
 * メール・Slack は、その人の行を初めて作ったときと、強い理由に上がったときだけ送る。
 * どちらだったかは、書いた後の行（returning）が今回の型と件数のままかで分かる（足したなら件数が増え、
 * 弱い理由なら型が違う）ので、前もって読まない（D1 の往復を減らす）
 */
async function upsertOperationRows(
	ctx: AppContext,
	project: BulkNotifyInput['project'],
	opId: string,
	rows: BulkRow[]
): Promise<void> {
	const withIds = await Promise.all(
		rows.map(async (r) => ({ ...r, id: await bulkNotificationId(opId, r.userId) }))
	);
	const excluded = sql.raw('excluded.type');
	const stronger = sql`${rankSql(excluded)} > ${rankSql(notification.type)}`;
	const same = sql`${rankSql(excluded)} = ${rankSql(notification.type)}`;
	const [first, ...rest] = insertChunks(
		notification,
		withIds.map((r) => ({ ...r, actorId: ctx.actor.id, projectId: project.id }))
	).map((part) =>
		ctx.db
			.insert(notification)
			.values(part)
			.onConflictDoUpdate({
				target: notification.id,
				set: {
					type: sql`case when ${stronger} then excluded.type else ${notification.type} end`,
					count: sql`case when ${stronger} then excluded.count when ${same} then ${notification.count} + excluded.count else ${notification.count} end`,
					readAt: sql`case when ${stronger} or ${same} then null else ${notification.readAt} end`
				}
			})
			.returning({ id: notification.id, type: notification.type, count: notification.count })
	);
	const prune = pruneBulkNotifications(
		ctx.db,
		project.id,
		ctx.notificationRetentionDays,
		rows.length
	);
	const results = await ctx.db.batch([first, ...rest, ...(prune ? [prune] : [])]);
	// 結果の先頭 rest.length + 1 個が upsert（returning あり）。最後の DELETE の結果は使わない。
	// batch の結果は要素の型が緩いので、upsert の文の型で受け、returning の列を変えたらここで型エラーにする
	const upserted: Awaited<typeof first>[] = results.slice(0, rest.length + 1);
	const written = new Map<string, Pick<typeof notification.$inferSelect, 'id' | 'type' | 'count'>>(
		upserted.flat().map((r) => [r.id, r])
	);
	const fresh = withIds.filter((r) => {
		const after = written.get(r.id);
		return after?.type === r.type && after.count === r.count;
	});
	if (fresh.length > 0) await sendBulkExternal(ctx, project, fresh);
}

async function sendBulkExternal(
	ctx: AppContext,
	project: BulkNotifyInput['project'],
	rows: BulkRow[]
): Promise<void> {
	const { target, mailUsers } = await externalTargets(
		ctx,
		rows.map((r) => r.userId),
		rows.filter((r) => EMAIL_NOTIFICATION_TYPES.has(r.type)).map((r) => r.userId)
	);
	const byUser = new Map(rows.map((r) => [r.userId, r]));
	const src = { baseUrl: ctx.baseUrl, project, actorName: ctx.actor.name };
	if (target) {
		for (const l of target.links)
			sendLater(ctx, target.cfg, l, bulkDirectMessage(src, byUser.get(l.userId)!));
	}
	const accountUrl = `${ctx.baseUrl}/account`;
	sendMailsLater(
		ctx,
		mailUsers.map((u) => ({
			userId: u.id,
			mail: notificationMail(u.email, bulkDirectMessage(src, byUser.get(u.id)!), accountUrl)
		}))
	);
}
