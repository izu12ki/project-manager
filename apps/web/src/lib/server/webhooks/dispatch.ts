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
import { issue, type WebhookEventKind } from '../db/schema';
import type { CustomFieldDef } from '#lib/custom-fields.ts';
import { apiIssue, projectUrl } from '../services/api-views';
import { customFieldsQuery, toCustomFieldDef } from '../services/custom-fields';
import { byProjectId } from '../services/project-access';
import { issueListQuery, selectIssueList, toIssueListItems } from '../services/issues';
import { eventKindOf, withoutDescriptionText, type WebhookBody } from './payload';
import { webhooksQuery, type WebhookTarget } from './query';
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
	| {
			kind: 'issues_bulk_updated';
			items: { issueId: string; changes: IssueChangeItem[]; commentId?: string }[];
			/** 画面のまとめて操作で全課題に付けたコメント（付けたときだけ） */
			comment?: { body: string; createdAt: Date };
	  };

type WebhookProject = { id: string; key: string; name: string };

/** プロジェクトの webhook（送信に要る列）。batch にも入れられる */
export function projectWebhooksQuery(db: DB, projectId: string) {
	return webhooksQuery(db, (col) => eq(col, projectId));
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

type SingleTrigger = Extract<WebhookTrigger, { number: number }>;
type BulkTrigger = Exclude<WebhookTrigger, SingleTrigger>;
type Hook = WebhookTarget;

/** 1 件の課題を API の課題詳細と同じ列で（削除した課題も読む）。batch にも入れられる */
function issueDetailQuery(db: DB, projectId: string, number: number) {
	return selectIssueList(db, { description: issue.description }).where(
		and(eq(issue.projectId, projectId), eq(issue.number, number))
	);
}

function singleBody(
	ctx: AppContext,
	project: WebhookProject,
	trigger: SingleTrigger,
	row: Awaited<ReturnType<typeof issueDetailQuery>>[number],
	defs: CustomFieldDef[]
): WebhookBody {
	const head = { event: trigger.kind, ...bodyBase(ctx, project) };
	const [item] = toIssueListItems([row]);
	const detail = { ...apiIssue(ctx, project.key, item, defs), description: item.description };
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

/** 一括の本文。課題は 1 回の select で読み直す（本文の全文は入れない） */
async function bulkBody(
	ctx: AppContext,
	project: WebhookProject,
	trigger: BulkTrigger
): Promise<WebhookBody> {
	const head = { event: trigger.kind, ...bodyBase(ctx, project) };
	const ids =
		trigger.kind === 'issues_bulk_created'
			? trigger.issueIds
			: trigger.items.map((it) => it.issueId);
	// 課題と属性の定義は 1 回の batch で読む
	const [rows, fieldRows] = await ctx.db.batch([
		issueListQuery(ctx.db, and(eq(issue.projectId, project.id), inList(issue.id, ids)), [
			asc(issue.number)
		]),
		customFieldsQuery(ctx.db, byProjectId(project.id))
	]);
	const defs = fieldRows.map(toCustomFieldDef);
	const issues = toIssueListItems(rows).map((r) => ({
		id: r.id,
		api: apiIssue(ctx, project.key, r, defs)
	}));
	if (trigger.kind === 'issues_bulk_created') return { ...head, issues: issues.map((i) => i.api) };
	const itemOf = new Map(trigger.items.map((it) => [it.issueId, it]));
	const items = issues.map((i) => {
		const it = itemOf.get(i.id);
		const commentId = it?.commentId;
		return {
			issue: i.api,
			changes: withoutDescriptionText(it?.changes ?? []),
			...(commentId ? { comment: { id: commentId, url: `${i.api.url}#comment-${commentId}` } } : {})
		};
	});
	if (!trigger.comment) return { ...head, items };
	return {
		...head,
		comment: {
			author: apiUser(ctx.actor),
			body: trigger.comment.body,
			createdAt: trigger.comment.createdAt.toISOString()
		},
		items
	};
}

/**
 * 出来事を送る webhook の選択（webhook.events）。null は選択に関係なく送る（テスト送信）。
 * コメント付きの一括更新は「更新」か「コメント」のどちらかを選んだ webhook に送る
 * （コメントだけを選んだ連携にも、画面でまとめて付けたコメントが届くように）
 */
function eventKindsOf(trigger: WebhookTrigger): WebhookEventKind[] | null {
	const kind = eventKindOf(trigger.kind);
	if (kind === null) return null;
	return trigger.kind === 'issues_bulk_updated' && trigger.comment ? [kind, 'commented'] : [kind];
}

/** 本文を 1 回だけ文字列にして、webhook ごとに署名して送る */
async function send(ctx: AppContext, hooks: Hook[], body: WebhookBody) {
	const text = JSON.stringify(body);
	await Promise.all(
		hooks.map(async (h) => {
			const result = await deliver(ctx.fetch, h, { event: body.event, id: body.id, body: text });
			if (!result.ok) console.error(`[webhook] ${h.id} ${body.event}: ${result.error}`);
			await recordResult(ctx.db, h, result);
		})
	);
}

async function run(
	ctx: AppContext,
	project: WebhookProject,
	trigger: WebhookTrigger,
	preloaded?: Hook[]
) {
	const kinds = eventKindsOf(trigger);
	const selected = (hooks: Hook[]) =>
		hooks.filter((h) => kinds === null || kinds.some((k) => h.events.includes(k)));
	if ('number' in trigger) {
		// 1 件の出来事は、webhook と課題を同じ batch（D1 への 1 往復）で読む。D1 の往復ごとに CPU 時間が
		// かかるので（本番の計測で、読み直しの 3 往復を含む送信で保存が 8ms → 11〜15ms）、webhook がなくても
		// 課題の 1 行を一緒に読み、往復を増やさない
		const [hooks, [row], fieldRows] = await ctx.db.batch([
			projectWebhooksQuery(ctx.db, project.id),
			issueDetailQuery(ctx.db, project.id, trigger.number),
			// 本文の customFields に要る定義も同じ往復で読む
			customFieldsQuery(ctx.db, byProjectId(project.id))
		]);
		const targets = selected(hooks);
		if (targets.length === 0 || !row) return;
		await send(
			ctx,
			targets,
			singleBody(ctx, project, trigger, row, fieldRows.map(toCustomFieldDef))
		);
		return;
	}
	// 一括は課題が最大 100 件なので、webhook があるときだけ読む
	const targets = selected(preloaded ?? (await projectWebhooksQuery(ctx.db, project.id)));
	if (targets.length === 0) return;
	await send(ctx, targets, await bulkBody(ctx, project, trigger));
}

/**
 * 書き込みの確定後に呼ぶ。中身はすべて ctx.waitUntil の中で行い、例外を投げない。
 * hooks は呼び出し側が先に読んだ webhook（一括のときだけ使う。画面のまとめて操作は最初の読み取りに入れて往復を減らす）
 */
export function dispatchWebhooks(
	ctx: AppContext,
	project: WebhookProject,
	trigger: WebhookTrigger,
	hooks?: Hook[]
): void {
	ctx.waitUntil(
		run(ctx, project, trigger, hooks).catch((e) => {
			console.error('[webhook] failed', e);
		})
	);
}
