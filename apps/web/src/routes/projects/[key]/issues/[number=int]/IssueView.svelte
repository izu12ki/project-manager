<script module lang="ts">
	type RenderMarkdown = typeof import('#lib/markdown/render.ts').renderMarkdown;
	let rendererLoad: Promise<RenderMarkdown> | undefined;
	/**
	 * コメントの Markdown を HTML にする関数を読み込む。大きい（gzip で約 48KB）ので、ページの JS とは分け、
	 * 課題を開いたときにコメントの取得と並行して読み込む。2 回目以降は同じものを返す
	 */
	function loadRenderer(): Promise<RenderMarkdown> {
		rendererLoad ??= import('#lib/markdown/render.ts').then((m) => m.renderMarkdown);
		// 失敗したら次に開いたときに読み込み直す
		rendererLoad.catch(() => (rendererLoad = undefined));
		return rendererLoad;
	}

	/** 表示した課題の詳細の値（同じ課題を開き直したときに、前の表示の値かどうかを見分ける） */
	const shownDetails = new WeakSet<object>();
</script>

<script lang="ts">
	import {
		Calendar,
		CalendarClock,
		CircleCheck,
		CircleDot,
		Copy,
		CornerLeftUp,
		Eye,
		Flag,
		Hourglass,
		ListTree,
		Milestone,
		Paperclip,
		Pencil,
		Plus,
		Shapes,
		Tag,
		Timer,
		Trash2,
		UsersRound
	} from '@lucide/svelte';
	import { onMount, tick, untrack } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import { SvelteSet } from 'svelte/reactivity';
	import { formatBytes } from '#lib/attachment-rules.ts';
	import CommentReactions from '#lib/components/CommentReactions.svelte';
	import CustomFieldInputs from '#lib/components/CustomFieldInputs.svelte';
	import DraftBanner from '#lib/components/DraftBanner.svelte';
	import ConfirmAction from '#lib/components/ConfirmAction.svelte';
	import MarkdownEditor from '#lib/components/MarkdownEditor.svelte';
	import MultiSelect from '#lib/components/MultiSelect.svelte';
	import {
		clearDraft,
		draftWriter,
		isStale,
		readDraft,
		restoredValues,
		type Draft,
		type DraftBase,
		type DraftTarget
	} from '#lib/drafts.ts';
	import FormAlert from '#lib/components/FormAlert.svelte';
	import IssueTypeTag from '#lib/components/IssueTypeTag.svelte';
	import PriorityPill from '#lib/components/PriorityPill.svelte';
	import ReactionPicker from '#lib/components/ReactionPicker.svelte';
	import StatusPill from '#lib/components/StatusPill.svelte';
	import {
		DONE_STATUS,
		ISSUE_CHANGE_FIELD_LABEL,
		PRIORITIES,
		PRIORITY_LABEL,
		RESOLUTIONS,
		RESOLUTION_LABEL,
		colorFor,
		formatDateTime,
		milestoneLabel
	} from '#lib/labels.ts';
	import {
		changedCustomFields,
		customFieldsFromForm,
		visibleCustomValues
	} from '#lib/custom-fields.ts';
	import { toggleReactionIn } from '#lib/reactions.ts';
	import { toast } from '#lib/toast.svelte.ts';
	import { downloadUrl } from '#lib/download.ts';
	import {
		getAttachments,
		getChanges,
		getComments,
		getDescriptionDiff,
		getIssueDetail,
		getParentCandidates,
		postComment,
		reactToComment,
		readIssueNotifications,
		removeAttachment,
		removeComment,
		saveIssue,
		setWatching,
		updateComment
	} from './issue.remote';
	import { getUnreadCount } from '#lib/notifications.remote.ts';
	import { page } from '$app/state';

	interface Props {
		projectKey: string;
		number: number;
		/** 'sheet' はタイムラインなどの横に出す 1 列表示。削除は詳細ページでだけ行う */
		variant?: 'page' | 'sheet';
		/** 属性の保存に成功したとき（呼び出し側の一覧を取り直すため） */
		onsaved?: () => void;
	}
	let { projectKey, number, variant = 'page', onsaved }: Props = $props();
	const ref = $derived({ key: projectKey, number });
	const me = $derived(page.data.user);
	// 同じページで別の課題に切り替えても入力が混ざらないよう、フォームは課題ごとに分ける。
	// 保存のたびにも作り直す。フォームは一度入力した項目の値を持ち続け、後でボードなどで
	// 変わっても表示が追いつかないため
	let saves = $state(0);
	const save = $derived(saveIssue.for(`${projectKey}-${number}-${saves}`));
	const post = $derived(postComment.for(`${projectKey}-${number}`));
	// query は分けておき、コメントの更新では課題側を取り直さない
	const detailQuery = $derived(getIssueDetail(ref));
	// コメント・編集履歴・添付は課題側とは別のリクエストで取る。待たずに current で読み、課題側が届けば先に出す
	// （コメントなどは届くまで読み込み中を出す）
	const commentsQuery = $derived(getComments(ref));
	const changesQuery = $derived(getChanges(ref));
	const attachmentsQuery = $derived(getAttachments(ref));
	// 開いた課題に自分宛ての未読（通知・ウォッチ）があれば既読にする（サイドバーの未読数はコマンドが取り直す）。
	// なければリクエストを送らず、詳細と一緒に届いた未読数でサイドバーを更新する。課題ごとに 1 回だけ決める。
	// kit は使わなくなった query の値を少しの間持つので、同じ課題を開き直すと前に表示した値がそのまま出る。
	// その値なら、詳細・コメント・変更履歴・添付を取り直し、取り直した値で決める（古い表示と古い未読で判断しない）
	let readChecked: object | undefined;
	$effect(() => {
		const q = detailQuery;
		const loaded = q.current;
		if (!loaded) return;
		if (readChecked !== q) {
			if (shownDetails.has(loaded)) {
				untrack(() => {
					void q.refresh();
					void commentsQuery.refresh();
					void changesQuery.refresh();
					void attachmentsQuery.refresh();
				});
				return;
			}
			readChecked = q;
			const { key, number } = ref;
			untrack(() => {
				if (loaded.unread) void readIssueNotifications({ key, number }).catch(() => {});
				else getUnreadCount().set(loaded.unreadCounts);
			});
		}
		shownDetails.add(loaded);
	});
	/**
	 * query の取得を始めてから first を返す（query は current などを読んだときに取りにいく）。
	 * 課題側を待った後で読むと、課題側が届くまで取得が始まらず、往復の長い環境では待ちが倍になる
	 */
	function startingAlso<T>(first: T, ...others: { loading: boolean }[]): T {
		untrack(() => others.forEach((q) => q.loading));
		return first;
	}
	const detail = $derived(
		await startingAlso(detailQuery, commentsQuery, changesQuery, attachmentsQuery)
	);
	const comments = $derived(commentsQuery.current);
	const changes = $derived(changesQuery.current);
	const attachments = $derived(attachmentsQuery.current);
	// コメントの Markdown はサーバーの CPU 時間を使わないよう、ブラウザで HTML にする
	let renderMarkdown = $state<RenderMarkdown>();
	let rendererFailed = $state(false);
	loadRenderer().then(
		(render) => (renderMarkdown = render),
		() => (rendererFailed = true)
	);
	const activityLoaded = $derived(
		comments !== undefined && changes !== undefined && renderMarkdown !== undefined
	);
	const activityFailed = $derived(!!(commentsQuery.error || changesQuery.error) || rendererFailed);
	/**
	 * コメントの本文の HTML。リアクションや投稿のたびにコメントを取り直すので、同じ本文は変換し直さない。
	 * 課題キーをリンクにするプロジェクト（見られるもの）が変わったら作り直す
	 */
	const commentHtml = $derived.by(() => {
		const render = renderMarkdown;
		const projectKeys = new Set(detail.projectKeys);
		// 描画中に足していくだけの控えなので、変更を通知しない Map でよい
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const cache = new Map<string, string>();
		return (body: string) => {
			if (!render) return '';
			let html = cache.get(body);
			if (html === undefined) cache.set(body, (html = render(body, { projectKeys })));
			return html;
		};
	});
	// コメントと編集履歴を時刻順に並べる
	const activity = $derived(
		[
			...(comments ?? []).map((c) => ({ kind: 'comment' as const, id: c.id, at: c.createdAt, c })),
			...(changes ?? []).map((h) => ({ kind: 'change' as const, id: h.id, at: h.createdAt, h }))
		].sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id))
	);
	// 「コメントのみ表示」にすると編集履歴を隠す。選んだ表示はブラウザごとに覚える
	const COMMENTS_ONLY_KEY = 'issue-comments-only';
	let commentsOnly = $state(false);
	onMount(() => {
		try {
			commentsOnly = localStorage.getItem(COMMENTS_ONLY_KEY) === '1';
		} catch {
			// localStorage が使えない環境ではすべて表示のまま
		}
	});
	// リンク先のコメント（URL の #）は、コメントをブラウザで取った後に描かれるので、
	// ブラウザのスクロールでは届かない。最初に読み込めたときに改めてスクロールする
	let scrolledToHash = false;
	$effect(() => {
		if (!activityLoaded || scrolledToHash) return;
		scrolledToHash = true;
		const target = location.hash.slice(1);
		if (/^(comment|change)-/.test(target)) {
			void tick().then(() => document.getElementById(target)?.scrollIntoView());
		}
	});
	function setCommentsOnly(value: boolean) {
		commentsOnly = value;
		try {
			if (value) localStorage.setItem(COMMENTS_ONLY_KEY, '1');
			else localStorage.removeItem(COMMENTS_ONLY_KEY);
		} catch {
			// 覚えられなくても切り替えはできる
		}
	}
	const shownActivity = $derived(
		commentsOnly ? activity.filter((e) => e.kind === 'comment') : activity
	);
	// 件数が多いときは新しい 20 件だけを出し、それより前は「以前の◯件を表示」で開く。
	// 開いた状態は課題ごと（シートで別の課題に切り替えたら閉じる）
	const RECENT_COUNT = 20;
	let expandedFor = $state<string | null>(null);
	const issueKey = $derived(`${projectKey}-${number}`);
	/** 親課題の候補を取った課題（親課題の欄にフォーカスしたとき） */
	let parentOptionsFor = $state<string | null>(null);
	const hiddenCount = $derived.by(() => {
		const hidden = shownActivity.length - RECENT_COUNT;
		if (hidden <= 0 || expandedFor === issueKey) return 0;
		// 通知などのリンクで開いたコメントが隠れる位置にあるときは折りたたまない
		const target = page.url.hash.slice(1);
		if (target && shownActivity.slice(0, hidden).some((e) => `${e.kind}-${e.id}` === target)) {
			return 0;
		}
		return hidden;
	});
	const visibleActivity = $derived(
		hiddenCount > 0 ? shownActivity.slice(hiddenCount) : shownActivity
	);
	const mentionCandidates = $derived(
		detail.assignees.filter((u) => !u.disabled).map(({ id, name }) => ({ id, name }))
	);

	async function deleteAttachment(attachmentId: string) {
		try {
			await removeAttachment({ ...ref, attachmentId });
		} catch {
			failed();
		}
	}
	const issue = $derived(detail.issue);
	/** 属性フォームの各項目の、表示中の課題での値（入力の初期値と、変えたかどうかの比較に使う） */
	const shown = $derived({
		title: issue.title,
		description: issue.description,
		typeId: issue.typeId ?? '',
		status: issue.status,
		resolution: issue.resolution ?? '',
		priority: issue.priority,
		parentNumber: issue.parent ? String(issue.parent.number) : '',
		milestoneId: issue.milestoneId ?? '',
		startDate: issue.startDate ?? '',
		dueDate: issue.dueDate ?? '',
		estimatedHours: issue.estimatedHours === null ? '' : String(issue.estimatedHours),
		actualHours: issue.actualHours === null ? '' : String(issue.actualHours)
	});
	const perms = $derived(detail.perms);
	/** 保存済みの種別（見出しのタグに出す） */
	const savedType = $derived(detail.issueTypes.find((t) => t.id === issue.typeId));
	// 種別の select で選んだ（まだ保存していない）種別。選んだ種別に出す属性を決める。保存したら課題の値に戻す
	let pickedType = $state<{ issue: string; id: string }>();
	const selectedTypeId = $derived(
		(pickedType?.issue === issueKey ? pickedType.id : shown.typeId) || null
	);
	/** 選んでいる種別で出す属性の今の値（保存済み） */
	const customValues = $derived(
		visibleCustomValues(detail.customFields, selectedTypeId, issue.customValues)
	);
	// ウォッチの付け外しの結果。課題の詳細は取り直さない（本文の HTML をサーバーで作り直さないため）。
	// 同じページで別の課題に切り替えたら使わないよう、課題キーと組にして持つ
	let watchOverride = $state<{ issueKey: string; watching: boolean }>();
	const watching = $derived(
		watchOverride?.issueKey === issueKey ? watchOverride.watching : detail.watching
	);
	let watchBusy = $state(false);
	async function toggleWatch() {
		const target = issueKey;
		watchBusy = true;
		try {
			const res = await setWatching({ ...ref, watching: !watching });
			watchOverride = { issueKey: target, watching: res.watching };
		} catch {
			failed();
		} finally {
			watchBusy = false;
		}
	}
	const canSave = $derived(perms.edit || perms.changeStatus || perms.assign);
	/**
	 * タイトル・本文の編集を始めたときの入力欄の初期値。null なら表示モード。
	 * シートで別の課題に切り替えたら閉じるよう、課題キーと組にして持つ
	 */
	let editStart = $state<{
		issue: string;
		title: string;
		body: string;
		/** 編集を始めたときの保存済みの値（バックアップの後にほかの人が変えたかを見分ける） */
		base: DraftBase;
	} | null>(null);
	const editing = $derived(editStart?.issue === issueKey);
	// 課題を切り替えたら編集を閉じる（課題のページでは、同じコンポーネントのまま別の課題に移る）。
	// 開いたままにすると、戻ってきたときに編集を始めたときの値で入力欄を開き直してしまう。入力は帯から復元する
	$effect.pre(() => {
		void issueKey;
		untrack(() => {
			if (editStart && editStart.issue !== issueKey) editStart = null;
		});
	});
	let editRegion = $state<HTMLElement>();
	let discardDialog = $state<HTMLDialogElement>();
	const savedTitleBody = () => ({ title: shown.title, body: shown.description });
	function startEdit() {
		editStart = {
			issue: issueKey,
			title: shown.title,
			body: shown.description,
			base: savedTitleBody()
		};
	}
	/** 編集中のタイトル・本文の入力欄の値 */
	function editedValues() {
		return {
			title: editRegion?.querySelector<HTMLInputElement>('#issue-title')?.value ?? '',
			body:
				editRegion?.querySelector<HTMLTextAreaElement>('textarea#issue-description')?.value ?? ''
		};
	}
	/** 保存済みの値から変えていなければそのまま閉じ、変えていれば破棄するかを確かめる */
	function cancelEdit() {
		const { title, body } = editedValues();
		if (title.trim() === shown.title.trim() && body.trim() === shown.description.trim()) {
			// 打って元に戻した分は flush で消える。前からあったバックアップは残るので読み直す
			editWriter?.flush();
			editStart = null;
			editDraft = readEditDraft();
		} else discardDialog?.showModal();
	}

	// 保存していないタイトル・本文の入力のバックアップ（$lib/drafts.ts）。ユーザー ID は値で持ち、
	// page.data が取り直されても（ID が同じなら）書き込みを作り直さない
	const userId = $derived(me?.id);
	const editTarget = $derived<DraftTarget | null>(
		userId ? { kind: 'edit', userId, projectKey, number } : null
	);
	const editWriter = $derived(editTarget && draftWriter(editTarget));
	// 課題を切り替えたとき・画面を離れるときは、待たずに書く
	$effect(() => {
		const w = editWriter;
		return () => w?.flush();
	});
	/** 表示中の課題のバックアップ（帯に出す）。localStorage はブラウザでだけ読む */
	let editDraft = $state<{ issue: string; draft: Draft } | null>(null);
	/** 表示中の課題のバックアップを、どの課題のものかと組にして読む（課題を切り替えた直後に前の課題の帯を出さない） */
	function readIssueDraft(t: DraftTarget | null) {
		const draft = t && readDraft(t);
		return draft ? { issue: issueKey, draft } : null;
	}
	const readEditDraft = () => readIssueDraft(editTarget);
	$effect(() => {
		void editTarget;
		editDraft = untrack(readEditDraft);
	});
	function onEditInput() {
		if (editStart) editWriter?.schedule(editedValues(), savedTitleBody(), editStart.base);
	}
	function restoreEdit() {
		const d = editDraft?.draft;
		if (!d) return;
		// 注意を見た上で続けるので、次は今の値を元にして比べる
		editStart = { issue: issueKey, ...restoredValues(d, savedTitleBody()), base: savedTitleBody() };
		editDraft = null;
	}
	/** 保存・破棄したとき。待っている書き込みも捨てる（画面を離れたときの flush で戻ってこないように） */
	function discardEditBackup() {
		editWriter?.cancel();
		if (editTarget) clearDraft(editTarget);
		editDraft = null;
	}

	// 送っていないコメントのバックアップ。新しいコメントの欄だけ（既存のコメントの編集は対象外）
	const commentTarget = $derived<DraftTarget | null>(
		userId ? { kind: 'comment', userId, projectKey, number } : null
	);
	const commentWriter = $derived(commentTarget && draftWriter(commentTarget));
	$effect(() => {
		const w = commentWriter;
		return () => w?.flush();
	});
	let commentDraft = $state<{ issue: string; draft: Draft } | null>(null);
	$effect(() => {
		void commentTarget;
		commentDraft = untrack(() => readIssueDraft(commentTarget));
	});
	let commentFormEl = $state<HTMLFormElement>();
	function onCommentInput() {
		const body = commentFormEl?.querySelector('textarea')?.value ?? '';
		commentWriter?.schedule({ body }, { body: '' });
	}
	function restoreComment() {
		const textarea = commentFormEl?.querySelector('textarea');
		if (!commentDraft || !textarea) return;
		// 送信に失敗したときに戻すのと同じく、input を出して remote form とエディタに伝える
		textarea.value = commentDraft.draft.body;
		textarea.dispatchEvent(new Event('input', { bubbles: true }));
		commentDraft = null;
	}
	function discardCommentBackup() {
		commentWriter?.cancel();
		if (commentTarget) clearDraft(commentTarget);
		commentDraft = null;
	}
	/** 差分を開いている履歴（差分の計算は開いたときだけ行う） */
	const openDiffs = new SvelteSet<string>();
	let editingComment = $state<string | null>(null);
	const attrFormId = $derived(`issue-attributes-${variant}`);
	// チェックボックスを送る name（リモートフォームの配列フィールド）
	const assigneeName = $derived(save.fields.assigneeIds.as('checkbox', 'x').name);
	const categoryName = $derived(save.fields.categoryIds.as('checkbox', 'x').name);
	const customFieldsName = $derived(save.fields.customFields.as('hidden', '').name);
	/**
	 * カスタム属性の欄は remote form が作った name ではないので、入力・フォーカスのイベントをフォームに伝えない
	 * （伝えると remote form が name を解釈できず例外を出す）。値は dropUnchanged が送信のときに読む
	 */
	const isolateEvents: Attachment<HTMLElement> = (node) => {
		const stop = (e: Event) => e.stopPropagation();
		node.addEventListener('input', stop);
		node.addEventListener('focusout', stop);
		return () => {
			node.removeEventListener('input', stop);
			node.removeEventListener('focusout', stop);
		};
	};
	const issueHref = (n: number) => `/projects/${projectKey}/issues/${n}`;

	// 送るのは表示中の値から変えた項目だけにする。全項目を送ると、開いた後にタイムラインや
	// 他の人が変えた項目まで、画面に残っていた古い値で上書きしてしまう
	function dropUnchanged(e: FormDataEvent) {
		for (const field of Object.keys(shown) as (keyof typeof shown)[]) {
			const { name } = save.fields[field].as('text');
			if (e.formData.get(name) === shown[field]) e.formData.delete(name);
		}
		// 複数選択は、選んだ ID の集まりが変わっていなければ送らない
		for (const [name, current] of [
			[assigneeName, issue.assigneeIds],
			[categoryName, issue.categoryIds]
		] as const) {
			const ids = e.formData.getAll(name).filter(Boolean);
			if (ids.length === current.length && ids.every((id) => current.includes(id as string))) {
				e.formData.delete(name);
			}
		}
		// カスタム属性は、変えたものだけを JSON（{ 属性ID: 値 | null }）で 1 つの項目にして送る
		// 欄は remote form の自前の name ではないので、送信用の項目から外して読む
		const stripped = new FormData();
		for (const [key, value] of [...e.formData.entries()]) {
			if (!key.startsWith('cf:') && !key.startsWith('cfm:')) continue;
			e.formData.delete(key);
			stripped.append(key, value);
		}
		const changed = changedCustomFields(
			detail.customFields,
			selectedTypeId,
			customValues,
			customFieldsFromForm(stripped)
		);
		const customName = customFieldsName;
		if (Object.keys(changed).length > 0) e.formData.set(customName, JSON.stringify(changed));
		else e.formData.delete(customName);
	}

	async function deleteComment(commentId: string) {
		try {
			await removeComment({ ...ref, commentId });
		} catch {
			failed();
		}
	}

	// 押したらすぐ表示を変え、サーバーの結果で置き換える
	async function react(commentId: string, emoji: string) {
		if (!me) return;
		const user = { id: me.id, name: me.name };
		try {
			await reactToComment({ ...ref, commentId, emoji }).updates(
				commentsQuery.withOverride((list) =>
					list.map((c) =>
						c.id === commentId ? { ...c, reactions: toggleReactionIn(c.reactions, emoji, user) } : c
					)
				)
			);
		} catch {
			failed();
		}
	}

	async function downloadAttachment(a: { url: string; filename: string }) {
		try {
			await downloadUrl(a.url, a.filename);
		} catch {
			toast.error('ダウンロードできませんでした');
		}
	}

	const failed = () => toast.error('エラーが発生しました。時間をおいて再度お試しください');

	async function copyIssueKey(e: MouseEvent) {
		const key = `${projectKey}-${issue.number}`;
		try {
			await navigator.clipboard.writeText(e.shiftKey ? `${key} ${issue.title}` : key);
			toast.success('コピーしました');
		} catch {
			toast.error('コピーできませんでした');
		}
	}

	// 送信直後に自分のコメントを仮表示し、サーバーの結果で本物に置き換える
	type PendingComment = { id: number; body: string };
	let pendingComments = $state<PendingComment[]>([]);
	let nextPendingId = 0;

	const commentForm = $derived(
		post.enhance(async ({ element, submit }) => {
			const textarea = element.querySelector('textarea')!;
			const body = textarea.value.trim();
			const pending = { id: ++nextPendingId, body };
			pendingComments.push(pending);
			element.reset();
			let ok = false;
			try {
				ok = await submit();
			} catch {
				failed();
			} finally {
				pendingComments = pendingComments.filter((c) => c.id !== pending.id);
			}
			if (ok) discardCommentBackup();
			// 失敗して本文を戻したときは、戻すときの input で改めてバックアップされる
			else if (!textarea.value) {
				textarea.value = body;
				textarea.dispatchEvent(new Event('input', { bubbles: true }));
			}
		})
	);
</script>

<svelte:window
	onpagehide={() => {
		editWriter?.flush();
		commentWriter?.flush();
	}}
/>

{#snippet attributes()}
	<form
		id={attrFormId}
		class="card"
		style="padding: 20px"
		onformdata={dropUnchanged}
		{...save.enhance(async ({ submit }) => {
			// 編集していなかったときの保存（属性だけ）では、タイトル・本文のバックアップを残す
			const titleBodySent = editing;
			try {
				if (await submit()) {
					if (titleBodySent) discardEditBackup();
					editStart = null;
					pickedType = undefined;
					saves++;
					toast.success('保存しました');
					onsaved?.();
				}
			} catch {
				failed();
			}
		})}
	>
		<input {...save.fields.key.as('hidden', ref.key)} />
		<input {...save.fields.number.as('hidden', ref.number)} />
		<!-- 変えたカスタム属性の JSON を入れる欄（dropUnchanged が送信のときに値を決める） -->
		<input {...save.fields.customFields.as('hidden', '')} />
		<h2 class="card-title">属性</h2>
		<div class="prop-list">
			{#if detail.issueTypes.length > 0 || issue.typeId}
				<!-- 他の属性と同じく「保存」で保存する。選んだ時点で、下のカスタム属性の欄が選んだ種別のものに替わる -->
				<div class="prop-row">
					<label for={`issue-type-${variant}`}><Shapes style="--c: var(--c-teal)" />種別</label>
					<select
						class="select"
						id={`issue-type-${variant}`}
						{...save.fields.typeId.as('select', shown.typeId)}
						disabled={!perms.edit}
						onchange={(e) => (pickedType = { issue: issueKey, id: e.currentTarget.value })}
					>
						{#if !issue.typeId}<option value="">未設定</option>{/if}
						{#each detail.issueTypes as t (t.id)}
							<option value={t.id}>{t.name}</option>
						{/each}
					</select>
				</div>
			{/if}
			<div class="prop-row">
				<label for="issue-status"><CircleDot style="--c: var(--c-blue)" />ステータス</label>
				<select
					class="select"
					id="issue-status"
					{...save.fields.status.as('select', shown.status)}
					disabled={!perms.changeStatus}
				>
					{#each detail.statuses as s (s.key)}
						<option value={s.key}>{s.name}</option>
					{/each}
				</select>
			</div>
			<div class="prop-row">
				<label for="issue-resolution"><CircleCheck style="--c: var(--c-green)" />完了理由</label>
				<select
					class="select"
					id="issue-resolution"
					{...save.fields.resolution.as('select', shown.resolution)}
					disabled={!perms.edit}
				>
					<option value="">未設定</option>
					{#each RESOLUTIONS as r (r)}
						<option value={r}>{RESOLUTION_LABEL[r]}</option>
					{/each}
				</select>
			</div>
			<div class="prop-row">
				<label for="issue-priority"><Flag style="--c: var(--c-orange)" />優先度</label>
				<select
					class="select"
					id="issue-priority"
					{...save.fields.priority.as('select', shown.priority)}
					disabled={!perms.edit}
				>
					{#each PRIORITIES as p (p)}
						<option value={p}>{PRIORITY_LABEL[p]}</option>
					{/each}
				</select>
			</div>
			<div class="prop-row">
				<span class="prop-label" id={`issue-assignee-${variant}-label`}>
					<UsersRound style="--c: var(--c-pink)" />担当者
				</span>
				<div class="min-w-0">
					<!-- 全員外したときも送るための空の値（サービス側で除く） -->
					{#if perms.assign}<input type="hidden" name={assigneeName} value="" />{/if}
					<MultiSelect
						id={`issue-assignee-${variant}`}
						name={assigneeName}
						options={detail.assignees
							.filter((u) => !u.disabled || issue.assigneeIds.includes(u.id))
							.map((u) => ({ value: u.id, label: u.disabled ? `${u.name}（無効）` : u.name }))}
						selected={[...issue.assigneeIds]}
						placeholder="未割当"
						disabled={!perms.assign}
					/>
				</div>
			</div>
			<div class="prop-row">
				<label for={`issue-parent-${variant}`}>
					<CornerLeftUp style="--c: var(--c-violet)" />親課題
				</label>
				<div class="min-w-0">
					<input
						class="input"
						id={`issue-parent-${variant}`}
						list={`issue-parent-${variant}-options`}
						inputmode="numeric"
						placeholder={detail.children.length > 0 ? '子課題があるため設定不可' : '課題番号'}
						{...save.fields.parentNumber.as('text', shown.parentNumber)}
						disabled={!perms.edit || detail.children.length > 0}
						onfocus={() => (parentOptionsFor = issueKey)}
					/>
					<!-- 候補はプロジェクトの課題数だけ増えるので、欄を使うときに取る -->
					<datalist id={`issue-parent-${variant}-options`}>
						{#if parentOptionsFor === issueKey}
							{#await getParentCandidates(ref) then candidates}
								{#each candidates as c (c.number)}
									<option value={String(c.number)}>{projectKey}-{c.number} {c.title}</option>
								{/each}
							{:catch}
								<!-- 候補が出ないだけで、番号の入力はできる -->
							{/await}
						{/if}
					</datalist>
				</div>
			</div>
			<div class="prop-row">
				<span class="prop-label" id={`issue-category-${variant}-label`}>
					<Tag style="--c: var(--c-amber)" />カテゴリー
				</span>
				<div class="min-w-0">
					<!-- 全部外したときも送るための空の値（サービス側で除く） -->
					{#if perms.edit}<input type="hidden" name={categoryName} value="" />{/if}
					<MultiSelect
						id={`issue-category-${variant}`}
						name={categoryName}
						options={detail.categories.map((c) => ({ value: c.id, label: c.name }))}
						selected={[...issue.categoryIds]}
						placeholder="未設定"
						disabled={!perms.edit}
					/>
				</div>
			</div>
			<div class="prop-row">
				<label for="issue-milestone"><Milestone style="--c: var(--c-teal)" />マイルストーン</label>
				<select
					class="select"
					id="issue-milestone"
					{...save.fields.milestoneId.as('select', shown.milestoneId)}
					disabled={!perms.edit}
				>
					<option value="">未設定</option>
					{#each detail.milestones as m (m.id)}
						<option value={m.id}>{milestoneLabel(m)}{m.completedAt ? '（完了）' : ''}</option>
					{/each}
				</select>
			</div>
			<div class="prop-row">
				<label for="issue-start"><Calendar style="--c: var(--c-lime)" />開始日</label>
				<input
					class="input"
					id="issue-start"
					{...save.fields.startDate.as('date', shown.startDate)}
					disabled={!perms.edit}
				/>
			</div>
			<div class="prop-row">
				<label for="issue-due"><CalendarClock style="--c: var(--c-red)" />期限日</label>
				<input
					class="input"
					id="issue-due"
					{...save.fields.dueDate.as('date', shown.dueDate)}
					disabled={!perms.edit}
				/>
			</div>
			<!-- step="any": 矢印キーは 1 時間ずつ、小数（0.25 など）も入力できる。step="1" だと小数の値で属性フォーム全体を送れなくなる -->
			<div class="prop-row">
				<label for="issue-estimated-hours">
					<Hourglass style="--c: var(--c-violet)" />予定時間
				</label>
				<div class="hours-field">
					<input
						class="input"
						id="issue-estimated-hours"
						{...save.fields.estimatedHours.as('text', shown.estimatedHours)}
						type="number"
						inputmode="decimal"
						min="0"
						max="9999.99"
						step="any"
						disabled={!perms.edit}
					/>
					<span>時間</span>
				</div>
			</div>
			<div class="prop-row">
				<label for="issue-actual-hours"><Timer style="--c: var(--c-blue)" />実績時間</label>
				<div class="hours-field">
					<input
						class="input"
						id="issue-actual-hours"
						{...save.fields.actualHours.as('text', shown.actualHours)}
						type="number"
						inputmode="decimal"
						min="0"
						max="9999.99"
						step="any"
						disabled={!perms.edit}
					/>
					<span>時間</span>
				</div>
			</div>
			<!-- 保存のたびに作り直す（チェックなどの入力の状態を、保存した値に合わせる） -->
			{#key `${issueKey}-${saves}`}
				<div class="contents" {@attach isolateEvents}>
					<CustomFieldInputs
						defs={detail.customFields}
						typeId={selectedTypeId}
						values={customValues}
						disabled={!perms.edit}
					/>
				</div>
			{/key}
		</div>
		{#if canSave}
			<!-- タイトル・本文の編集中なら、それも一緒に保存する（入力欄は form 属性でこのフォームに紐づく） -->
			<button type="submit" class="btn btn-primary">保存</button>
		{:else}
			<p class="hint">この課題の属性は変更できません</p>
		{/if}
	</form>
{/snippet}

<section class="detail" class:sheet={variant === 'sheet'}>
	<div class="grid min-w-0 grid-cols-1 gap-6">
		{#if issue.deletedAt}
			<div role="status" class="alert">
				<Trash2 />
				<div>
					この課題は {issue.deletedByName ?? '—'} が {formatDateTime(issue.deletedAt)} に削除しました（閲覧のみ）。
				</div>
			</div>
		{/if}
		<header class="grid gap-2">
			{#if issue.parent}
				<a href={issueHref(issue.parent.number)} class="parent-link">
					<CornerLeftUp size={14} class="shrink-0" />
					<span class="mono shrink-0">{projectKey}-{issue.parent.number}</span>
					<span class="truncate">{issue.parent.title}</span>
				</a>
			{/if}
			<div class="flex flex-wrap items-center gap-2">
				<span class="mono text-[0.8125rem] text-muted-foreground">{projectKey}-{issue.number}</span>
				{#if savedType}<IssueTypeTag name={savedType.name} color={savedType.color} />{/if}
				<StatusPill status={issue.status} statuses={detail.statuses} />
				<PriorityPill priority={issue.priority} />
			</div>
			<!-- 編集中は、見出しの位置にタイトル・本文の入力欄を出す（下の section） -->
			<div class="flex items-start gap-2" hidden={editing}>
				<h1 class="page-title" style="font-size: 1.375rem; text-wrap: pretty">{issue.title}</h1>
				{#if perms.edit && !issue.deletedAt}
					<button type="button" class="btn btn-outline btn-sm mt-0.5 shrink-0" onclick={startEdit}>
						<Pencil />編集
					</button>
				{/if}
				{#if !issue.deletedAt}
					<button
						type="button"
						class="btn btn-outline btn-sm mt-0.5 shrink-0"
						aria-pressed={watching}
						title={watching
							? 'ウォッチをやめます'
							: 'ウォッチすると、更新されたときに「ウォッチ中」に未読の印が付きます'}
						disabled={!perms.watch || watchBusy}
						onclick={toggleWatch}
					>
						<Eye />{watching ? 'ウォッチ中' : 'ウォッチする'}
					</button>
				{/if}
				<button
					type="button"
					class="btn btn-outline btn-sm mt-0.5 shrink-0"
					title="課題キーをクリップボードにコピーします。Shiftキーを押しながらクリックすると課題キーと件名をコピーします。"
					onclick={copyIssueKey}
				>
					<Copy />課題キーをコピー
				</button>
			</div>
			<p class="m-0 text-[0.8125rem] text-muted-foreground">
				{issue.reporterName} が {formatDateTime(issue.createdAt)} に起票
			</p>
		</header>

		{#if editing && editStart}
			<!-- title/description は属性フォーム(id=attrFormId)に form 属性で紐づける。
			     下の「保存」も属性の「保存」も同じフォームを送り、変えた項目をまとめて 1 回で保存する -->
			<section
				class="card"
				aria-label="タイトル・本文の編集"
				bind:this={editRegion}
				oninput={onEditInput}
			>
				<div class="field">
					<label class="label" for="issue-title">タイトル</label>
					<input
						class="input"
						id="issue-title"
						{...save.fields.title.as('text', editStart.title)}
						form={attrFormId}
						required
						maxlength={200}
					/>
				</div>
				<div class="field">
					<label class="label" for="issue-description">本文</label>
					<MarkdownEditor
						id="issue-description"
						{...save.fields.description.as('text', editStart.body)}
						form={attrFormId}
						rows={10}
						label="本文"
						projectKey={ref.key}
						{mentionCandidates}
					/>
				</div>
				<div class="flex justify-end gap-2">
					<button type="button" class="btn btn-outline" onclick={cancelEdit}>キャンセル</button>
					<button type="submit" class="btn btn-primary" form={attrFormId}>保存</button>
				</div>
				<ConfirmAction
					bind:dialog={discardDialog}
					onconfirm={async () => {
						discardEditBackup();
						editStart = null;
					}}
					title="タイトル・本文の変更を破棄しますか？"
					confirmLabel="破棄する"
					cancelLabel="編集を続ける"
				/>
			</section>
		{/if}

		{#if variant === 'sheet'}{@render attributes()}{/if}

		{#each save.fields.allIssues() ?? [] as i (i.message)}<FormAlert message={i.message} />{/each}

		{#if !editing && editDraft?.issue === issueKey && perms.edit && !issue.deletedAt}
			<DraftBanner
				savedAt={editDraft.draft.savedAt}
				stale={isStale(editDraft.draft, savedTitleBody())}
				onrestore={restoreEdit}
				ondiscard={discardEditBackup}
			/>
		{/if}

		{#if !editing}
			<div class="card body">
				{#if issue.description}
					<!-- eslint-disable-next-line svelte/no-at-html-tags -- markdown-it(html:false) で生成した HTML -->
					<div class="markdown">{@html issue.descriptionHtml}</div>
				{:else}
					<p class="m-0 text-muted-foreground">本文はありません</p>
				{/if}
			</div>
		{/if}

		{#if !issue.parent && (detail.children.length > 0 || perms.create)}
			<section class="card children" aria-label="子課題">
				<div class="flex items-center gap-2">
					<h2 class="card-title flex items-center gap-1.5">
						<ListTree class="size-4" /> 子課題
						{#if detail.children.length > 0}
							<span class="text-[0.8125rem] font-normal text-muted-foreground">
								{detail.children.filter((c) => c.status === DONE_STATUS).length} / {detail.children
									.length} 完了
							</span>
						{/if}
					</h2>
					{#if perms.create}
						<a
							href={`/projects/${projectKey}/issues/new?parent=${issue.number}`}
							class="btn btn-outline btn-sm ml-auto"
						>
							<Plus />子課題を追加
						</a>
					{/if}
				</div>
				<!-- 子課題がないときは見出しと追加ボタンだけにする -->
				{#if detail.children.length > 0}
					<ul>
						{#each detail.children as c (c.id)}
							<li>
								<a href={issueHref(c.number)} class="child-link">
									<span class="mono shrink-0 text-[0.8125rem] text-muted-foreground">
										{projectKey}-{c.number}
									</span>
									<span class="min-w-0 truncate">{c.title}</span>
								</a>
								<span class="ml-auto flex shrink-0 items-center gap-2">
									{#if c.assignees.length > 0}
										<span class="max-w-40 truncate text-xs text-muted-foreground">
											{c.assignees.map((u) => u.name).join('、')}
										</span>
									{/if}
									<StatusPill status={c.status} statuses={detail.statuses} />
								</span>
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		{/if}

		{#if attachments && attachments.length > 0}
			<section class="card attachments" aria-label="添付ファイル">
				<h2 class="card-title flex items-center gap-1.5">
					<Paperclip class="size-4" /> 添付ファイル数: {attachments.length}
				</h2>
				<ul>
					{#each attachments as a (a.id)}
						<li>
							{#if a.isImage}
								<!-- 新しいタブで開くと、直接開くのと同じく添付の表示画面が出る -->
								<a href={a.url} target="_blank" rel="noopener">{a.filename}</a>
							{:else}
								<!-- `<a href download>` は使わない。リンクを押すのは直接開くのと同じ扱いで、静的な枠が保存されるおそれがある -->
								<button type="button" class="link-btn" onclick={() => downloadAttachment(a)}>
									{a.filename}
								</button>
							{/if}
							<span class="text-xs text-muted-foreground">
								{formatBytes(a.size)} · {a.uploaderName} · {formatDateTime(a.createdAt)}
							</span>
							{#if a.canDelete}
								<ConfirmAction
									onconfirm={() => deleteAttachment(a.id)}
									title="添付ファイルの削除"
									description={`「${a.filename}」を削除してよろしいですか？\n本文やコメントからも表示できなくなります。`}
									confirmLabel="添付ファイルを削除する"
									triggerClass="icon-btn danger-hover ml-auto"
									triggerLabel={`${a.filename} を削除`}
								>
									{#snippet trigger()}<Trash2 />{/snippet}
								</ConfirmAction>
							{/if}
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		{#if !activityLoaded || activity.length > 0 || pendingComments.length > 0 || perms.comment}
			<section class="activity" aria-labelledby={`activity-title-${variant}`}>
				<div class="activity-head">
					<h2 class="card-title" id={`activity-title-${variant}`}>
						コメント
						{#if comments}<span class="activity-count">({comments.length})</span>{/if}
					</h2>
					{#if changes && changes.length > 0}
						<div class="view-toggle" role="group" aria-label="コメント欄の表示">
							<span class="view-toggle-label" aria-hidden="true">表示:</span>
							<button
								type="button"
								aria-pressed={!commentsOnly}
								onclick={() => setCommentsOnly(false)}
							>
								すべて表示
							</button>
							<button
								type="button"
								aria-pressed={commentsOnly}
								onclick={() => setCommentsOnly(true)}
							>
								コメントのみ表示
							</button>
						</div>
					{/if}
				</div>
				<div class="card activity-card">
					{#if !activityLoaded}
						<p class="activity-empty" role="status">
							{activityFailed
								? 'コメントを読み込めませんでした。再読み込みしてください'
								: '読み込み中…'}
						</p>
					{/if}
					{#if hiddenCount > 0}
						<button type="button" class="show-older" onclick={() => (expandedFor = issueKey)}>
							以前の {hiddenCount} 件を表示
						</button>
					{/if}
					{#each visibleActivity as e (e.id)}
						{#if e.kind === 'change'}
							{@const h = e.h}
							<article class="entry change" id={`change-${h.id}`}>
								<span class="avatar" style:--c={colorFor(h.actorName)}>{h.actorName[0]}</span>
								<div class="entry-main">
									<div class="entry-head">
										<div class="entry-meta">
											<span class="entry-author">{h.actorName}</span>
											<span class="entry-time">{formatDateTime(h.createdAt)}</span>
										</div>
									</div>
									<ul class="change-list">
										{#each h.changes as ch (ch.customFieldId ?? ch.field)}
											<li class:full={ch.field === 'description'}>
												{#if ch.field === 'description' && ch.from !== null && ch.to !== null}
													{@const before = ch.from}
													{@const after = ch.to}
													<details
														class="desc-diff"
														ontoggle={(e) =>
															e.currentTarget.open ? openDiffs.add(h.id) : openDiffs.delete(h.id)}
													>
														<summary>本文を変更しました（差分を表示）</summary>
														{#if openDiffs.has(h.id)}
															{#await import('#lib/components/DescriptionDiff.svelte') then { default: DescriptionDiff }}
																<DescriptionDiff {before} {after} />
															{/await}
														{/if}
													</details>
												{:else if ch.field === 'description' && h.hasDescriptionDiff}
													<!-- 差分は圧縮して別の列にあり、開いたときに取り寄せる -->
													<details
														class="desc-diff"
														ontoggle={(e) =>
															e.currentTarget.open ? openDiffs.add(h.id) : openDiffs.delete(h.id)}
													>
														<summary>本文を変更しました（差分を表示）</summary>
														{#if openDiffs.has(h.id)}
															{@const diffQuery = getDescriptionDiff({
																key: projectKey,
																number,
																changeId: h.id
															})}
															{#if diffQuery.current}
																{@const { before, after } = diffQuery.current}
																{#await import('#lib/components/DescriptionDiff.svelte') then { default: DescriptionDiff }}
																	<DescriptionDiff {before} {after} />
																{/await}
															{:else}
																<p class="activity-empty" role="status">
																	{diffQuery.error ? '差分を読み込めませんでした' : '読み込み中…'}
																</p>
															{/if}
														{/if}
													</details>
												{:else if ch.field === 'description'}
													<!-- 差分の保存を始める前の履歴 -->
													<span>本文を変更しました</span>
												{:else}
													<span class="change-field">
														{ch.label ?? ISSUE_CHANGE_FIELD_LABEL[ch.field]}
													</span>
													<span class="change-value">{ch.from ?? '未設定'}</span>
													<span class="change-arrow" aria-label="から">→</span>
													<span class="change-value">{ch.to ?? '未設定'}</span>
												{/if}
											</li>
										{/each}
									</ul>
								</div>
							</article>
						{:else}
							{@const c = e.c}
							<article class="entry comment" id={`comment-${c.id}`}>
								<span class="avatar" style:--c={colorFor(c.authorName)}>{c.authorName[0]}</span>
								<div class="entry-main">
									<div class="entry-head">
										<div class="entry-meta">
											<span class="entry-author">{c.authorName}</span>
											<span class="entry-time">{formatDateTime(c.createdAt)}</span>
										</div>
										<div class="entry-actions">
											{#if perms.comment}
												<ReactionPicker
													align="end"
													selected={c.reactions
														.filter((g) => g.users.some((u) => u.id === me?.id))
														.map((g) => g.emoji)}
													onpick={(emoji) => react(c.id, emoji)}
												/>
											{/if}
											{#if c.canModify}
												<button
													type="button"
													class="icon-btn"
													aria-label="コメントを編集"
													title="コメントを編集"
													aria-expanded={editingComment === c.id}
													onclick={() => (editingComment = editingComment === c.id ? null : c.id)}
												>
													<Pencil />
												</button>
												<ConfirmAction
													onconfirm={() => deleteComment(c.id)}
													title="コメントの削除"
													description="このコメントを削除してよろしいですか？&#10;この操作は元に戻せません。"
													confirmLabel="コメントを削除する"
													triggerClass="icon-btn danger-hover"
													triggerLabel="コメントを削除"
												>
													{#snippet trigger()}<Trash2 />{/snippet}
												</ConfirmAction>
											{/if}
										</div>
									</div>
									{#if editingComment === c.id}
										{@const edit = updateComment.for(c.id)}
										<form
											class="grid gap-2"
											{...edit.enhance(async ({ submit }) => {
												try {
													if (await submit()) editingComment = null;
												} catch {
													failed();
												}
											})}
										>
											{#each edit.fields.allIssues() ?? [] as i (i.message)}<FormAlert
													message={i.message}
												/>{/each}
											<input {...edit.fields.key.as('hidden', ref.key)} />
											<input {...edit.fields.number.as('hidden', ref.number)} />
											<input {...edit.fields.commentId.as('hidden', c.id)} />
											<MarkdownEditor
												{...edit.fields.body.as('text', c.body)}
												rows={4}
												required
												aria-label="コメントを編集"
												label="コメントを編集"
												projectKey={ref.key}
												{mentionCandidates}
											/>
											<div class="flex justify-end gap-2">
												<button
													type="button"
													class="btn btn-outline btn-sm"
													onclick={() => (editingComment = null)}
												>
													キャンセル
												</button>
												<button type="submit" class="btn btn-primary btn-sm">更新</button>
											</div>
										</form>
									{:else}
										<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown（生の HTML は文字のまま出す）で生成した HTML -->
										<div class="markdown">{@html commentHtml(c.body)}</div>
									{/if}
									<CommentReactions
										id={`comment-${c.id}`}
										reactions={c.reactions}
										meId={me?.id}
										canReact={perms.comment}
										ontoggle={(emoji) => react(c.id, emoji)}
									/>
								</div>
							</article>
						{/if}
					{/each}
					{#each pendingComments as c (c.id)}
						<article class="entry comment pending" aria-busy="true">
							<span class="avatar" style:--c={colorFor(me?.name ?? '')}>{me?.name[0]}</span>
							<div class="entry-main">
								<div class="entry-head">
									<div class="entry-meta">
										<span class="entry-author">{me?.name}</span>
										<span class="entry-time">送信中…</span>
									</div>
								</div>
								<p class="pending-body">{c.body}</p>
							</div>
						</article>
					{/each}
					{#if activityLoaded && shownActivity.length === 0 && pendingComments.length === 0 && !perms.comment}
						<!-- 「コメントのみ表示」で編集履歴だけの課題を見たとき -->
						<p class="activity-empty">コメントはありません</p>
					{/if}
					{#if perms.comment}
						<form
							{...commentForm}
							class="new-comment"
							bind:this={commentFormEl}
							oninput={onCommentInput}
						>
							<input {...post.fields.key.as('hidden', ref.key)} />
							<input {...post.fields.number.as('hidden', ref.number)} />
							<label class="label" for="new-comment">コメントを追加</label>
							{#if commentDraft?.issue === issueKey}
								<DraftBanner
									savedAt={commentDraft.draft.savedAt}
									onrestore={restoreComment}
									ondiscard={discardCommentBackup}
								/>
							{/if}
							{#each post.fields.allIssues() ?? [] as i (i.message)}<FormAlert
									message={i.message}
								/>{/each}
							<MarkdownEditor
								id="new-comment"
								{...post.fields.body.as('text')}
								rows={3}
								required
								label="コメントを追加"
								projectKey={ref.key}
								{mentionCandidates}
							/>
							<div class="flex items-center justify-end gap-2">
								<button type="submit" class="btn btn-primary">コメントする</button>
							</div>
						</form>
					{/if}
				</div>
			</section>
		{/if}
	</div>

	{#if variant === 'page'}
		<aside class="side">
			{@render attributes()}
			{#if perms.delete}
				<ConfirmAction
					action="?/delete"
					title="課題の削除"
					description="この課題を削除してよろしいですか？&#10;課題は一覧から消え、一覧の「削除した課題」から閲覧だけできます。"
					confirmLabel="課題を削除する"
					triggerClass="btn btn-danger w-full"
				>
					{#snippet trigger()}<Trash2 />課題を削除{/snippet}
				</ConfirmAction>
			{/if}
		</aside>
	{/if}
</section>

<style>
	.detail {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 24px;
		align-items: start;
	}
	.side {
		display: grid;
		gap: 16px;
	}
	@media (min-width: 1100px) {
		.detail:not(.sheet) {
			grid-template-columns: minmax(0, 1fr) 18.75rem;
			column-gap: 40px;
		}
		.side {
			position: sticky;
			top: 80px;
		}
	}
	/* 大きい画面では本文と属性の間を広げ、画面幅を使い切る（+layout の .container も広がる） */
	@media (min-width: 1400px) {
		.detail:not(.sheet) {
			grid-template-columns: minmax(0, 1fr) 21.25rem;
			column-gap: 64px;
		}
	}
	.body {
		padding: 20px 24px;
	}
	@media (min-width: 560px) {
		.sheet .prop-list {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			column-gap: 20px;
		}
	}
	/* コメント欄: 見出しの下に 1 枚のカードを置き、コメントと編集履歴を区切り線で並べる */
	.activity {
		display: grid;
		gap: 12px;
	}
	.activity-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 16px;
	}
	.activity-count {
		font-size: 0.875rem;
		font-weight: 400;
		color: var(--muted-foreground);
	}
	.view-toggle {
		display: flex;
		align-items: center;
		gap: 4px;
		margin-left: auto;
		font-size: 0.8125rem;
	}
	.view-toggle-label {
		margin-right: 4px;
		color: var(--muted-foreground);
	}
	.view-toggle button {
		height: 28px;
		padding: 0 12px;
		border: none;
		border-radius: 999px;
		background: transparent;
		color: var(--muted-foreground);
		font: inherit;
		cursor: pointer;
	}
	.view-toggle button:hover {
		background: var(--accent);
		color: var(--foreground);
	}
	.view-toggle button[aria-pressed='true'] {
		background: var(--primary);
		color: var(--primary-foreground);
		font-weight: 700;
	}
	.activity-card {
		--inner-radius: calc(var(--radius-md) - 1px);
		gap: 0;
		padding: 0;
	}
	.activity-card > * + * {
		border-top: 1px solid var(--border);
	}
	/* 先頭と末尾の行の背景（ハイライトやフォーム）がカードの角からはみ出ないようにする */
	.activity-card > :first-child {
		border-radius: var(--inner-radius) var(--inner-radius) 0 0;
	}
	.activity-card > :last-child {
		border-bottom-right-radius: var(--inner-radius);
		border-bottom-left-radius: var(--inner-radius);
	}
	.entry {
		scroll-margin-top: 80px;
		display: grid;
		grid-template-columns: 36px minmax(0, 1fr);
		gap: 14px;
		padding: 18px 24px;
	}
	.entry .avatar {
		--size: 36px;
	}
	.entry:target {
		background: color-mix(in oklch, var(--primary-soft) 60%, transparent);
	}
	.entry-main {
		display: grid;
		gap: 10px;
		min-width: 0;
	}
	.entry-head {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		min-height: 36px;
	}
	.entry-meta {
		display: grid;
		gap: 2px;
		min-width: 0;
		line-height: 1.35;
	}
	.entry-author {
		font-size: 0.875rem;
		font-weight: 700;
		overflow-wrap: anywhere;
	}
	.entry-time {
		font-size: 0.75rem;
		color: var(--muted-foreground);
		font-variant-numeric: tabular-nums;
	}
	.entry-actions {
		display: flex;
		align-items: center;
		margin-left: auto;
	}
	.entry :global(.danger-hover:hover) {
		color: var(--destructive);
	}
	.change-list {
		display: grid;
		gap: 4px;
		margin: 0;
		padding: 0;
		list-style: none;
		font-size: 0.8125rem;
	}
	.change-list li {
		position: relative;
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 2px 6px;
		min-width: 0;
		padding-left: 16px;
	}
	/* Backlog と同じく、変更した項目は白抜きの丸で並べる */
	.change-list li::before {
		content: '';
		position: absolute;
		top: calc(0.5lh - 4px);
		left: 1px;
		width: 8px;
		height: 8px;
		border: 1.5px solid var(--muted-foreground);
		border-radius: 50%;
		opacity: 0.6;
	}
	.change-list li.full {
		display: block;
	}
	.change-field {
		color: var(--muted-foreground);
	}
	.change-field::after {
		content: ':';
	}
	.change-arrow {
		color: var(--muted-foreground);
	}
	.change-value {
		overflow-wrap: anywhere;
	}
	.desc-diff summary {
		width: fit-content;
		cursor: pointer;
	}
	.desc-diff[open] summary {
		margin-bottom: 6px;
	}
	.comment.pending {
		opacity: 0.6;
	}
	.pending-body {
		margin: 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.show-older {
		width: 100%;
		padding: 12px 16px;
		border: none;
		background: transparent;
		color: var(--primary-ink);
		font: inherit;
		font-size: 0.8125rem;
		cursor: pointer;
	}
	.show-older:hover {
		background: var(--accent);
	}
	.activity-empty {
		margin: 0;
		padding: 18px 24px;
		font-size: 0.8125rem;
		color: var(--muted-foreground);
	}
	.new-comment {
		display: grid;
		gap: 8px;
		padding: 18px 24px 20px;
		background: var(--muted);
	}
	/* 狭い画面とシートでは左右の余白を詰める */
	@media (max-width: 559px) {
		.entry,
		.activity-empty,
		.new-comment {
			padding-right: 16px;
			padding-left: 16px;
		}
		.entry {
			gap: 12px;
		}
	}
	.sheet .entry,
	.sheet .activity-empty,
	.sheet .new-comment {
		padding-right: 16px;
		padding-left: 16px;
	}
	.parent-link {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		width: fit-content;
		max-width: 100%;
		font-size: 0.8125rem;
		color: var(--muted-foreground);
	}
	.parent-link:hover {
		color: var(--foreground);
	}
	/* 子課題がないときは見出しと追加ボタンの 1 行だけになるので、上下の余白を詰める */
	.children {
		gap: 12px;
		padding: 14px 24px;
	}
	.children ul {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.children li {
		display: flex;
		align-items: center;
		gap: 12px;
		min-width: 0;
		min-height: 40px;
		border-top: 1px solid var(--border);
	}
	.child-link {
		display: flex;
		align-items: center;
		gap: 12px;
		min-width: 0;
	}
	.attachments ul {
		display: grid;
		gap: 6px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.attachments li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 12px;
		min-width: 0;
	}
	.attachments li a,
	.attachments li .link-btn {
		overflow-wrap: anywhere;
	}
	/* ダウンロードのボタン。リンクと同じ見た目にする */
	.link-btn {
		padding: 0;
		border: 0;
		background: none;
		font: inherit;
		text-align: left;
		color: inherit;
		cursor: pointer;
	}
	.link-btn:hover {
		text-decoration: underline;
	}
</style>
