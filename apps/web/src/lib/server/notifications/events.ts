import type { Priority, Status } from '#lib/labels.ts';

/** services が notify に渡す出来事。ID と本文だけを持ち、名前の解決は notify が行う */
export type IssueEvent =
	| { kind: 'issue_created'; assigneeIds: string[]; priority: Priority; description: string }
	/** 新しく担当者になった人 */
	| { kind: 'assignees_added'; assigneeIds: string[] }
	| { kind: 'status_changed'; from: Status; to: Status }
	| { kind: 'commented'; commentId: string; body: string }
	/** 説明（commentId = null）またはコメントの編集。before/after の差分で増えたメンションだけ扱う */
	| { kind: 'mentions_added'; commentId: string | null; before: string; after: string };

export interface NotifyInput {
	project: { id: string; key: string; name: string };
	issue: { id: string; number: number; title: string };
	events: IssueEvent[];
}

/** 一括 API の更新。課題ごとの出来事を notifyBulk がまとめる */
export interface BulkNotifyInput {
	project: NotifyInput['project'];
	/**
	 * 画面のまとめて操作の操作 ID（ブラウザが作る）。25 件ずつ何度も呼ぶので、同じ操作の通知は受け取る人ごとに
	 * 1 行にまとめ、メール・Slack も 1 通にする。一括 API では付けない（呼ぶたびに別の通知）
	 */
	opId?: string;
	/**
	 * 呼び出し側がすでに読んだ受け取り手（課題ごとの起票者・書き込み後の担当者・コメントした人と、通知を受け取れる人）。
	 * あれば notifyBulk は読み直さない（画面のまとめて操作で D1 の往復を減らす）
	 */
	preloaded?: {
		participants: Map<
			string,
			{ reporterId: string; assigneeIds: string[]; commenterIds: string[] }
		>;
		receiverIds: Set<string>;
	};
	items: { issue: NotifyInput['issue']; events: IssueEvent[] }[];
}
