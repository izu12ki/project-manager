import * as v from 'valibot';
import { command, form, query } from '$app/server';
import { attachmentUrl, isSafeImage } from '#lib/attachment-rules.ts';
import { existingCustomValues } from '#lib/custom-fields.ts';
import { can } from '#lib/server/authz.ts';
import { renderMarkdown } from '#lib/markdown/render.ts';
import { getUnreadCount } from '#lib/notifications.remote.ts';
import { AppError } from '#lib/server/errors.ts';
import { remoteContext, runCommand, runForm, runQuery } from '#lib/server/remote-helpers.ts';
import { deleteAttachment, getAttachmentRows } from '#lib/server/services/attachments.ts';
import {
	addComment,
	deleteComment,
	editComment,
	getCommentRows,
	toggleReaction
} from '#lib/server/services/comments.ts';
import { getIssueDetailRows } from '#lib/server/services/issue-detail.ts';
import {
	listIssueChanges,
	readDescriptionDiff,
	listParentCandidates,
	updateIssue
} from '#lib/server/services/issues.ts';
import { markIssueRead } from '#lib/server/services/notifications.ts';
import { visibleProjectKeys } from '#lib/server/services/projects.ts';
import { unwatchIssue, watchIssue } from '#lib/server/services/watches.ts';

const IssueRef = v.object({
	key: v.string(),
	number: v.pipe(v.number(), v.integer(), v.minValue(1))
});

const IssueRefFields = IssueRef.entries;
const opt = v.optional(v.string());

/** 画面が送る customFields（JSON の文字列）をオブジェクトにする。壊れていれば 400（runForm と同じ AppError） */
function parseCustomFieldsJson(raw: string | undefined): Record<string, unknown> | undefined {
	if (raw === undefined) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new AppError('validation', 'カスタム属性の値が正しくありません');
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		throw new AppError('validation', 'カスタム属性の値が正しくありません');
	}
	return parsed as Record<string, unknown>;
}

export const getIssueDetail = query(IssueRef, ({ key, number }) => {
	const ctx = remoteContext();
	return runQuery(async () => {
		// 同時に呼んで、詳細と同じ読み取りの batch（DB への 1 往復）に入れる
		const [
			{
				project,
				issue,
				children,
				assignees,
				statuses,
				issueTypes,
				categories,
				milestones,
				customFields,
				watching,
				unread,
				unreadCounts
			},
			projectKeys
		] = await Promise.all([getIssueDetailRows(ctx, key, number), visibleProjectKeys(ctx)]);
		const res = { reporterId: issue.reporterId };
		// 削除した課題は閲覧だけできる
		const writable = !project.archivedAt && !issue.deletedAt;
		return {
			issue: {
				...issue,
				// 消した属性・選択肢の値は送らない
				customValues: existingCustomValues(customFields, issue.customValues),
				descriptionHtml: renderMarkdown(issue.description, { projectKeys })
			},
			// コメントの Markdown はブラウザで HTML にする（getComments）。課題キーをリンクにするのに使う
			projectKeys: [...projectKeys],
			assignees,
			statuses,
			issueTypes,
			categories,
			customFields,
			// 完了済みは選択肢から外す。ただし現在設定されているものは残す
			milestones: milestones.filter((m) => !m.completedAt || m.id === issue.milestoneId),
			children,
			watching,
			/** 開いたときに既読にするものがあるか。なければ画面は既読のリクエストを送らず、unreadCounts でサイドバーを更新する */
			unread,
			unreadCounts,
			perms: {
				writable,
				create: writable && can(ctx.actor, 'issue:create'),
				comment: writable && can(ctx.actor, 'comment:create'),
				edit: writable && can(ctx.actor, 'issue:edit', res),
				changeStatus: writable && can(ctx.actor, 'issue:changeStatus', res),
				assign: writable && can(ctx.actor, 'issue:assign', res),
				delete: writable && can(ctx.actor, 'issue:delete', res),
				watch: writable && can(ctx.actor, 'issue:watch')
			}
		};
	});
});

/** 親課題の候補。プロジェクトの課題数だけ増えるので、詳細とは別に親課題の欄を使うときだけ取る */
export const getParentCandidates = query(IssueRef, ({ key, number }) => {
	const ctx = remoteContext();
	return runQuery(() => listParentCandidates(ctx, key, number));
});

/**
 * コメントは Markdown のまま返し、ブラウザで HTML にする（IssueView）。サーバーで変換すると
 * 件数に比例して CPU 時間がかかり、コメントの多い課題で Workers Free の 10ms を超えるため
 */
export const getComments = query(IssueRef, ({ key, number }) => {
	const ctx = remoteContext();
	return runQuery(async () => {
		const { project, issue, comments } = await getCommentRows(ctx, key, number);
		return comments.map((c) => ({
			...c,
			canModify:
				!project.archivedAt &&
				!issue.deletedAt &&
				can(ctx.actor, 'comment:modify', { authorId: c.authorId })
		}));
	});
});

export const getChanges = query(IssueRef, ({ key, number }) => {
	const ctx = remoteContext();
	return runQuery(() => listIssueChanges(ctx, key, number));
});

/** 履歴の本文の変更前後（圧縮して残してあるので、差分を開いたときに 1 件だけ読む） */
export const getDescriptionDiff = query(
	v.object({ ...IssueRefFields, changeId: v.string() }),
	({ key, number, changeId }) => {
		const ctx = remoteContext();
		return runQuery(() => readDescriptionDiff(ctx, key, number, changeId));
	}
);

export const getAttachments = query(IssueRef, ({ key, number }) => {
	const ctx = remoteContext();
	return runQuery(async () => {
		const { project, issue, attachments } = await getAttachmentRows(ctx, key, number);
		return attachments.map((a) => ({
			...a,
			url: attachmentUrl(project.key, a.id),
			isImage: isSafeImage(a.contentType),
			canDelete:
				!project.archivedAt &&
				!issue.deletedAt &&
				can(ctx.actor, 'attachment:delete', { uploaderId: a.uploaderId })
		}));
	});
});

export const saveIssue = form(
	v.object({
		...IssueRefFields,
		title: opt,
		typeId: opt,
		resolution: opt,
		description: opt,
		status: opt,
		priority: opt,
		assigneeIds: v.optional(v.array(v.string())),
		parentNumber: opt,
		categoryIds: v.optional(v.array(v.string())),
		milestoneId: opt,
		startDate: opt,
		dueDate: opt,
		// 文字列のまま送る（数のフィールドにすると空欄が undefined になり、消して保存できない）
		estimatedHours: opt,
		actualHours: opt,
		// 変えた属性だけの JSON（{ 属性ID: 値 | null }）。IssueView の dropUnchanged が作る
		customFields: opt
	}),
	({ key, number, customFields, ...rest }) =>
		runForm(async () => {
			const input = { ...rest, customFields: parseCustomFieldsJson(customFields) };
			const changed = await updateIssue(remoteContext(), key, number, input);
			// 変わったものだけ同じ応答で返す（取り直す分だけ CPU 時間がかかる）。詳細は何も変わらなくても返す。
			// 1 つも取り直さないと、ブラウザは画面のすべての query を取り直す
			void getIssueDetail({ key, number }).refresh();
			if (changed.length > 0) void getChanges({ key, number }).refresh();
			// 添付は本文で参照したときだけ課題に紐付く
			if (changed.includes('description')) void getAttachments({ key, number }).refresh();
			return { saved: true };
		})
);

export const postComment = form(
	v.object({ ...IssueRefFields, body: v.string() }),
	({ key, number, body }) =>
		runForm(async () => {
			await addComment(remoteContext(), key, number, { body });
			void getComments({ key, number }).refresh();
			void getAttachments({ key, number }).refresh();
		})
);

export const updateComment = form(
	v.object({ ...IssueRefFields, commentId: v.string(), body: v.string() }),
	({ key, number, commentId, body }) =>
		runForm(async () => {
			await editComment(remoteContext(), key, number, commentId, { body });
			void getComments({ key, number }).refresh();
			void getAttachments({ key, number }).refresh();
		})
);

export const removeComment = command(
	v.object({ ...IssueRefFields, commentId: v.string() }),
	({ key, number, commentId }) =>
		runCommand(async () => {
			await deleteComment(remoteContext(), key, number, commentId);
			void getComments({ key, number }).refresh();
		})
);

export const reactToComment = command(
	v.object({ ...IssueRefFields, commentId: v.string(), emoji: v.string() }),
	({ key, number, commentId, emoji }) =>
		runCommand(async () => {
			await toggleReaction(remoteContext(), key, number, commentId, { emoji });
			void getComments({ key, number }).refresh();
		})
);

export const removeAttachment = command(
	v.object({ ...IssueRefFields, attachmentId: v.string() }),
	({ key, number, attachmentId }) =>
		runCommand(async () => {
			await deleteAttachment(remoteContext(), attachmentId);
			void getAttachments({ key, number }).refresh();
		})
);

export const readIssueNotifications = command(IssueRef, ({ key, number }) =>
	runCommand(async () => {
		await markIssueRead(remoteContext(), key, number);
		void getUnreadCount().refresh();
	})
);

/** ウォッチの付け外し。サイドバーのウォッチ中の未読数も取り直す（外した課題が未読だったとき） */
export const setWatching = command(
	v.object({ ...IssueRefFields, watching: v.boolean() }),
	({ key, number, watching }) =>
		runCommand(async () => {
			const ctx = remoteContext();
			if (watching) await watchIssue(ctx, key, number);
			else await unwatchIssue(ctx, key, number);
			void getUnreadCount().refresh();
			return { watching };
		})
);
