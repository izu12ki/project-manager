// 課題の書き込みが確定した後に、プロジェクトの Webhook へ送る。
// 保存の経路に読み取りを足さないよう、webhook の読み取りから送信まですべてレスポンスの後（waitUntil）で行う。
// 設定のないプロジェクトでは webhook の 1 回の読み取りだけで終わる
import { and, asc, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { IssueChangeItem } from '#lib/labels.ts';
import { apiUser } from '../api';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { inList } from '../db/limits';
import { issue, webhook } from '../db/schema';
import { apiIssue, apiIssueDetail, projectUrl } from '../services/api-views';
import { getIssue, issueListQuery, toIssueListItems } from '../services/issues';
import { eventKindOf, withoutDescriptionText, type WebhookBody } from './payload';
import { deliver, recordResult } from './send';

export type WebhookTrigger =
	| { kind: 'issue_created'; number: number }
	| { kind: 'issue_updated'; number: number; changes: IssueChangeItem[] }
	| {
			kind: 'issue_commented';
			number: number;
			comment: { id: string; body: string; createdAt: Date };
	  }
	| { kind: 'issue_deleted'; number: number }
	| { kind: 'issues_bulk_created'; issueIds: string[] }
	| { kind: 'issues_bulk_updated'; items: { issueId: string; changes: IssueChangeItem[] }[] };

type WebhookProject = { id: string; key: string; name: string };

/** プロジェクトの webhook（送信に要る列）。batch にも入れられる */
export function projectWebhooksQuery(db: DB, projectId: string) {
	return db
		.select({
			id: webhook.id,
			url: webhook.url,
			secret: webhook.secret,
			events: webhook.events,
			lastError: webhook.lastError
		})
		.from(webhook)
		.where(eq(webhook.projectId, projectId));
}

/** 共通の項目（出来事ごとの ID・日時・プロジェクト・操作した人） */
export function bodyBase(ctx: AppContext, project: WebhookProject) {
	return {
		id: uuidv7(),
		createdAt: new Date().toISOString(),
		project: { key: project.key, name: project.name, url: projectUrl(ctx, project.key) },
		actor: apiUser(ctx.actor)
	};
}

/** 課題を読み直して本文を作る（課題が見つからなければ getIssue が投げる） */
async function buildBody(
	ctx: AppContext,
	project: WebhookProject,
	trigger: WebhookTrigger
): Promise<WebhookBody> {
	const head = { event: trigger.kind, ...bodyBase(ctx, project) };
	if (trigger.kind === 'issues_bulk_created' || trigger.kind === 'issues_bulk_updated') {
		const ids =
			trigger.kind === 'issues_bulk_created'
				? trigger.issueIds
				: trigger.items.map((it) => it.issueId);
		const rows = await issueListQuery(
			ctx.db,
			and(eq(issue.projectId, project.id), inList(issue.id, ids)),
			[asc(issue.number)]
		);
		const issues = toIssueListItems(rows).map((r) => ({
			id: r.id,
			api: apiIssue(ctx, project.key, r)
		}));
		if (trigger.kind === 'issues_bulk_created')
			return { ...head, issues: issues.map((i) => i.api) };
		const changesOf = new Map(trigger.items.map((it) => [it.issueId, it.changes]));
		return {
			...head,
			items: issues.map((i) => ({
				issue: i.api,
				changes: withoutDescriptionText(changesOf.get(i.id) ?? [])
			}))
		};
	}
	const { issue: row } = await getIssue(ctx, project.key, trigger.number);
	const detail = apiIssueDetail(ctx, project.key, row);
	switch (trigger.kind) {
		case 'issue_updated':
			return { ...head, issue: detail, changes: trigger.changes };
		case 'issue_commented':
			return {
				...head,
				issue: detail,
				comment: {
					id: trigger.comment.id,
					author: apiUser(ctx.actor),
					body: trigger.comment.body,
					createdAt: trigger.comment.createdAt.toISOString(),
					url: `${detail.url}#comment-${trigger.comment.id}`
				}
			};
		default:
			return { ...head, issue: detail };
	}
}

async function run(ctx: AppContext, project: WebhookProject, trigger: WebhookTrigger) {
	const kind = eventKindOf(trigger.kind);
	const hooks = (await projectWebhooksQuery(ctx.db, project.id)).filter(
		(h) => kind === null || h.events.includes(kind)
	);
	if (hooks.length === 0) return;
	const body = await buildBody(ctx, project, trigger);
	const text = JSON.stringify(body);
	await Promise.all(
		hooks.map(async (h) => {
			const result = await deliver(ctx.fetch, h, { event: body.event, id: body.id, body: text });
			if (!result.ok) console.error(`[webhook] ${h.id} ${body.event}: ${result.error}`);
			await recordResult(ctx.db, h, result);
		})
	);
}

/** 書き込みの確定後に呼ぶ。中身はすべて ctx.waitUntil の中で行い、例外を投げない */
export function dispatchWebhooks(
	ctx: AppContext,
	project: WebhookProject,
	trigger: WebhookTrigger
): void {
	ctx.waitUntil(
		run(ctx, project, trigger).catch((e) => {
			console.error('[webhook] failed', e);
		})
	);
}
