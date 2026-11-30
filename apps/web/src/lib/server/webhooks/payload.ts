// Webhook の本文の形。課題は REST API（GET /api/v1/projects/{key}/issues/{number}）と同じ形で送る
import type { IssueChangeItem } from '#lib/labels.ts';
import type { WebhookEventKind } from '../db/schema';
import type { ApiIssue } from '../services/api-views';

export type WebhookEventName =
	| 'issue_created'
	| 'issue_updated'
	| 'issue_commented'
	| 'issue_deleted'
	| 'issues_bulk_created'
	| 'issues_bulk_updated'
	| 'ping';

const KIND: Record<WebhookEventName, WebhookEventKind | null> = {
	issue_created: 'created',
	issues_bulk_created: 'created',
	issue_updated: 'updated',
	issues_bulk_updated: 'updated',
	issue_commented: 'commented',
	issue_deleted: 'deleted',
	ping: null
};

/** その出来事を送るかを決める選択（webhook.events）。null は選択に関係なく送る（テスト送信） */
export function eventKindOf(name: WebhookEventName): WebhookEventKind | null {
	return KIND[name];
}

export type WebhookComment = {
	id: string;
	author: { id: string; name: string };
	body: string;
	createdAt: string;
	url: string;
};

/** 一括更新（画面のまとめて操作）で全課題に付けた同じコメント。課題ごとの ID と URL は items[].comment */
export type WebhookBulkComment = {
	author: { id: string; name: string };
	body: string;
	createdAt: string;
};

export type WebhookBody = {
	event: WebhookEventName;
	/** 出来事ごとの ID（X-PM-Delivery と同じ）。同じ出来事を複数の webhook に送るときは同じ値 */
	id: string;
	createdAt: string;
	project: { key: string; name: string; url: string };
	actor: { id: string; name: string };
	issue?: ApiIssue & { description: string };
	changes?: IssueChangeItem[];
	comment?: WebhookComment | WebhookBulkComment;
	issues?: ApiIssue[];
	items?: {
		issue: ApiIssue;
		changes: IssueChangeItem[];
		comment?: { id: string; url: string };
	}[];
};

/** 一括の本文に本文（description）の全文を入れない。変わったことだけ伝え、全文は API で取ってもらう */
export function withoutDescriptionText(changes: IssueChangeItem[]): IssueChangeItem[] {
	return changes.map((c) => (c.field === 'description' ? { ...c, from: null, to: null } : c));
}
