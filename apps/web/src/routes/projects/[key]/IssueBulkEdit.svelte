<script lang="ts">
	import { X } from '@lucide/svelte';
	import { invalidateAll } from '$app/navigation';
	import FormAlert from '#lib/components/FormAlert.svelte';
	import MultiSelect from '#lib/components/MultiSelect.svelte';
	import { nextPhase, runBulkEdit, type BulkEditChunkResult } from '#lib/issue-bulk-edit.ts';
	import {
		PRIORITIES,
		PRIORITY_LABEL,
		RESOLUTIONS,
		RESOLUTION_LABEL,
		type StatusDef
	} from '#lib/labels.ts';
	import { bulkEdit } from './issue-bulk-edit.remote';

	/**
	 * 課題一覧のまとめて操作の編集ダイアログ。選んだ課題に同じ変更とコメントを、BULK_EDIT_CHUNK 件ずつ送って当てる。
	 * 絞り込みのフォーム（GET）の外に置き、一覧の帯のボタンから open() で開く（CSV 出力と同じ）。
	 * 書けた課題は onWritten で選択から外してもらう。止まったら「続きから」で同じ操作 ID のまま残りを送る
	 * （サーバーは送り直しても二重に書かない）
	 */
	interface Option {
		id: string;
		name: string;
	}
	let {
		projectKey,
		statuses,
		issueTypes,
		assignees,
		categories,
		milestones,
		onWritten
	}: {
		projectKey: string;
		statuses: StatusDef[];
		issueTypes: Option[];
		assignees: Option[];
		categories: Option[];
		milestones: (Option & { completedAt: Date | null })[];
		/** 書けた（すでに同じ値だった分も含む）課題の番号。送り終えるたびに呼ぶ */
		onWritten: (numbers: number[]) => void;
	} = $props();

	/** 「変更しない」の値（ID・キーと重ならない） */
	const KEEP = '__keep';
	const titleId = $props.id();
	const count = (n: number) => n.toLocaleString('ja-JP');

	let dialog: HTMLDialogElement | undefined = $state();
	let total = $state(0);
	let typeId = $state(KEEP);
	let status = $state(KEEP);
	let resolution = $state(KEEP);
	let priority = $state(KEEP);
	let assigneeMode = $state<'keep' | 'replace' | 'none'>('keep');
	let assigneeIds = $state<string[]>([]);
	let categoryMode = $state<'keep' | 'replace' | 'none'>('keep');
	let categoryIds = $state<string[]>([]);
	let milestoneId = $state(KEEP);
	let startMode = $state<'keep' | 'set' | 'none'>('keep');
	let startDate = $state('');
	let dueMode = $state<'keep' | 'set' | 'none'>('keep');
	let dueDate = $state('');
	let comment = $state('');

	/** edit: 入力中、running: 送信中、stopped: 途中で止まった、finished: 全部送った */
	let phase = $state<'edit' | 'running' | 'stopped' | 'finished'>('edit');
	let pending: number[] = [];
	let opId = '';
	let sent: { changes: Record<string, unknown>; comment: string } | null = null;
	let done = $state(0);
	let skipped = $state<BulkEditChunkResult['skipped']>([]);
	let progress = $state<{ done: number; total: number } | null>(null);
	let message = $state('');
	let controller: AbortController | null = null;

	const openMilestones = $derived(milestones.filter((m) => !m.completedAt));

	/** 「変更しない」以外の項目（サーバーの changes の形） */
	const changes = $derived.by(() => {
		const c: Record<string, unknown> = {};
		if (typeId !== KEEP) c.typeId = typeId;
		if (status !== KEEP) c.status = status;
		if (resolution !== KEEP) c.resolution = resolution;
		if (priority !== KEEP) c.priority = priority;
		if (assigneeMode !== 'keep') c.assigneeIds = assigneeMode === 'none' ? [] : assigneeIds;
		if (categoryMode !== 'keep') c.categoryIds = categoryMode === 'none' ? [] : categoryIds;
		if (milestoneId !== KEEP) c.milestoneId = milestoneId;
		if (startMode !== 'keep') c.startDate = startMode === 'none' ? '' : startDate;
		if (dueMode !== 'keep') c.dueDate = dueMode === 'none' ? '' : dueDate;
		return c;
	});
	const datesFilled = $derived(
		(startMode !== 'set' || startDate !== '') && (dueMode !== 'set' || dueDate !== '')
	);
	const canSubmit = $derived(
		datesFilled && (Object.keys(changes).length > 0 || comment.trim() !== '')
	);
	const editable = $derived(phase === 'edit');

	/**
	 * 選んだ課題の編集を始める。前の操作が途中で止まっていれば（stopped）、新しく始めずにその続きを出す
	 * （同じ操作 ID の「続きから」で送り直さないと、書かれたか分からない分にコメントが二重に付く）
	 */
	export function open(numbers: number[]) {
		if (phase === 'stopped') {
			dialog?.showModal();
			return;
		}
		pending = numbers;
		total = numbers.length;
		typeId = status = resolution = priority = milestoneId = KEEP;
		assigneeMode = categoryMode = 'keep';
		assigneeIds = [];
		categoryIds = [];
		startMode = dueMode = 'keep';
		startDate = dueDate = comment = '';
		phase = 'edit';
		done = 0;
		skipped = [];
		progress = null;
		message = '';
		sent = null;
		dialog?.showModal();
	}

	/** 400 と 403（管理者が操作を使えるロールを限った）はサーバーの文言（担当にできない人など）を、それ以外は決まった文を出す */
	const failure = (err: unknown) => {
		const { status, body } = (err ?? {}) as { status?: number; body?: { message?: string } };
		return (status === 400 || status === 403) && body?.message
			? body.message
			: '変更できませんでした。もう一度お試しください';
	};

	/** 止まった操作をやめる（まとめて操作を終えたとき・選択の範囲が変わったとき。一覧が呼ぶ） */
	export function discard() {
		if (phase === 'stopped') phase = 'edit';
	}

	async function run() {
		const before = done + skipped.length;
		// 最初の送信で操作 ID と送る中身を決め、「続きから」でも同じものを送る
		if (!sent) {
			opId = crypto.randomUUID();
			sent = { changes: $state.snapshot(changes), comment: comment.trim() };
		}
		const body = sent;
		const own = new AbortController();
		controller = own;
		phase = 'running';
		message = '';
		const offset = total - pending.length;
		progress = { done: offset, total };
		const outcome = await runBulkEdit(
			pending,
			(numbers) =>
				bulkEdit({
					key: projectKey,
					opId,
					numbers,
					changes: body.changes,
					...(body.comment ? { comment: body.comment } : {})
				}),
			{
				signal: own.signal,
				onProgress: (n) => (progress = { done: offset + n, total })
			}
		);
		if (controller === own) controller = null;
		done += outcome.done.length;
		skipped = [...skipped, ...outcome.skipped];
		pending = outcome.remaining;
		if (outcome.done.length > 0) onWritten(outcome.done);
		if (outcome.error) message = failure(outcome.error);
		phase = nextPhase(outcome, before);
		if (phase === 'edit') {
			// 1 件も書く前にサーバーが断った（全件で同じになるエラーなど。何も書いていない）。入力を直して、新しい操作としてやり直せる
			sent = null;
			return;
		}
		await invalidateAll();
	}
</script>

<dialog
	bind:this={dialog}
	aria-labelledby={titleId}
	onclose={() => controller?.abort()}
	oncancel={(e) => {
		// 送信中は Esc で閉じない（キャンセルのボタンで止める）
		if (phase === 'running') e.preventDefault();
	}}
>
	<header>
		<h2 id={titleId}>{count(total)} 件の課題を編集</h2>
		<button
			type="button"
			class="close"
			aria-label="閉じる"
			disabled={phase === 'running'}
			onclick={() => dialog?.close()}
		>
			<X />
		</button>
	</header>
	<div class="body">
		{#if phase === 'finished'}
			<div class="result" role="status">
				<p>{count(done)} 件を変更しました</p>
				{#if skipped.length > 0}
					<p>{count(skipped.length)} 件は変更していません</p>
					<ul>
						{#each skipped as s (s.number)}
							<li><span class="mono">{projectKey}-{s.number}</span>: {s.message}</li>
						{/each}
					</ul>
				{/if}
			</div>
		{:else}
			<div class="fields">
				<label for="bulk-type">種別</label>
				<select id="bulk-type" class="select" bind:value={typeId} disabled={!editable}>
					<option value={KEEP}>変更しない</option>
					<option value="">なし</option>
					{#each issueTypes as t (t.id)}<option value={t.id}>{t.name}</option>{/each}
				</select>

				<label for="bulk-status">ステータス</label>
				<select id="bulk-status" class="select" bind:value={status} disabled={!editable}>
					<option value={KEEP}>変更しない</option>
					{#each statuses as s (s.key)}<option value={s.key}>{s.name}</option>{/each}
				</select>

				<label for="bulk-resolution">完了理由</label>
				<select id="bulk-resolution" class="select" bind:value={resolution} disabled={!editable}>
					<option value={KEEP}>変更しない</option>
					<option value="">未設定</option>
					{#each RESOLUTIONS as r (r)}<option value={r}>{RESOLUTION_LABEL[r]}</option>{/each}
				</select>

				<label for="bulk-priority">優先度</label>
				<select id="bulk-priority" class="select" bind:value={priority} disabled={!editable}>
					<option value={KEEP}>変更しない</option>
					{#each PRIORITIES as p (p)}<option value={p}>{PRIORITY_LABEL[p]}</option>{/each}
				</select>

				<label for="bulk-assignee-mode">担当者</label>
				<div class="stack">
					<select
						id="bulk-assignee-mode"
						class="select"
						bind:value={assigneeMode}
						disabled={!editable}
					>
						<option value="keep">変更しない</option>
						<option value="replace">置き換える</option>
						<option value="none">なし</option>
					</select>
					{#if assigneeMode === 'replace'}
						<span id="bulk-assignees-label" class="sr-only">置き換える担当者</span>
						<MultiSelect
							id="bulk-assignees"
							name="assigneeIds"
							options={assignees.map((u) => ({ value: u.id, label: u.name }))}
							bind:selected={assigneeIds}
							placeholder="担当者を選ぶ"
							disabled={!editable}
						/>
					{/if}
				</div>

				<label for="bulk-category-mode">カテゴリー</label>
				<div class="stack">
					<select
						id="bulk-category-mode"
						class="select"
						bind:value={categoryMode}
						disabled={!editable}
					>
						<option value="keep">変更しない</option>
						<option value="replace">置き換える</option>
						<option value="none">なし</option>
					</select>
					{#if categoryMode === 'replace'}
						<span id="bulk-categories-label" class="sr-only">置き換えるカテゴリー</span>
						<MultiSelect
							id="bulk-categories"
							name="categoryIds"
							options={categories.map((c) => ({ value: c.id, label: c.name }))}
							bind:selected={categoryIds}
							placeholder="カテゴリーを選ぶ"
							disabled={!editable}
						/>
					{/if}
				</div>

				<label for="bulk-milestone">マイルストーン</label>
				<select id="bulk-milestone" class="select" bind:value={milestoneId} disabled={!editable}>
					<option value={KEEP}>変更しない</option>
					<option value="">なし</option>
					{#each openMilestones as m (m.id)}<option value={m.id}>{m.name}</option>{/each}
				</select>

				<label for="bulk-start-mode">開始日</label>
				<div class="stack">
					<select id="bulk-start-mode" class="select" bind:value={startMode} disabled={!editable}>
						<option value="keep">変更しない</option>
						<option value="set">日付を指定</option>
						<option value="none">なし</option>
					</select>
					{#if startMode === 'set'}
						<input
							class="input"
							type="date"
							aria-label="開始日の日付"
							bind:value={startDate}
							disabled={!editable}
						/>
					{/if}
				</div>

				<label for="bulk-due-mode">期限日</label>
				<div class="stack">
					<select id="bulk-due-mode" class="select" bind:value={dueMode} disabled={!editable}>
						<option value="keep">変更しない</option>
						<option value="set">日付を指定</option>
						<option value="none">なし</option>
					</select>
					{#if dueMode === 'set'}
						<input
							class="input"
							type="date"
							aria-label="期限日の日付"
							bind:value={dueDate}
							disabled={!editable}
						/>
					{/if}
				</div>

				<label for="bulk-comment">コメント</label>
				<textarea id="bulk-comment" class="input" rows="3" bind:value={comment} disabled={!editable}
				></textarea>
			</div>
		{/if}
		{#if progress && phase !== 'finished'}
			<div class="progress">
				<progress max={Math.max(progress.total, 1)} value={progress.done}></progress>
				<span class="tabular-nums">{count(progress.done)} / {count(progress.total)} 件</span>
			</div>
		{/if}
		{#if phase === 'stopped'}
			<p role="status">{count(done)} 件を変更したところで止まりました</p>
		{/if}
		{#if message}<FormAlert {message} />{/if}
	</div>
	<div class="actions">
		{#if phase === 'running'}
			<button type="button" class="btn btn-outline" onclick={() => controller?.abort()}>
				キャンセル
			</button>
		{:else if phase === 'edit'}
			<button type="button" class="btn btn-outline" onclick={() => dialog?.close()}>
				キャンセル
			</button>
			<button type="button" class="btn btn-primary" disabled={!canSubmit} onclick={run}>
				変更する
			</button>
		{:else if phase === 'stopped'}
			<button type="button" class="btn btn-outline" onclick={() => (phase = 'finished')}>
				ここでやめる
			</button>
			<button type="button" class="btn btn-primary" onclick={run}>続きから</button>
		{:else}
			<button type="button" class="btn btn-primary" onclick={() => dialog?.close()}>閉じる</button>
		{/if}
	</div>
</dialog>

<style>
	dialog {
		margin: auto;
		width: calc(100% - 32px);
		max-width: 520px;
		max-height: calc(100dvh - 32px);
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		overflow: auto;
		background: var(--background);
		color: var(--foreground);
		box-shadow: 0 16px 48px rgb(0 0 0 / 0.2);
	}
	dialog::backdrop {
		background: var(--overlay);
	}
	header {
		position: sticky;
		top: 0;
		z-index: 1;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 8px 8px 8px 16px;
		background: var(--primary);
		color: var(--primary-foreground);
	}
	h2 {
		margin: 0;
		font-size: 0.9375rem;
		font-weight: 600;
	}
	.close {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		border: none;
		border-radius: var(--radius-sm);
		background: transparent;
		color: inherit;
		cursor: pointer;
	}
	.close:hover {
		background: rgb(255 255 255 / 0.15);
	}
	.close :global(svg) {
		width: 20px;
		height: 20px;
	}
	.body {
		display: grid;
		gap: 16px;
		padding: 20px 20px 0;
		font-size: 0.875rem;
	}
	p {
		margin: 0;
		line-height: 1.7;
		overflow-wrap: anywhere;
	}
	.fields {
		display: grid;
		grid-template-columns: max-content minmax(0, 1fr);
		align-items: center;
		gap: 10px 16px;
	}
	.fields > label {
		color: var(--muted-foreground);
		white-space: nowrap;
	}
	.stack {
		display: grid;
		gap: 6px;
		min-width: 0;
	}
	textarea {
		resize: vertical;
		min-height: 4.5rem;
	}
	.result ul {
		display: grid;
		gap: 4px;
		margin: 8px 0 0;
		padding: 0;
		list-style: none;
		max-height: 12rem;
		overflow: auto;
	}
	.progress {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	progress {
		flex: 1;
		min-width: 0;
		accent-color: var(--primary);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 12px;
		padding: 20px;
	}
	.actions .btn {
		min-width: 104px;
	}
	@media (max-width: 480px) {
		.fields {
			grid-template-columns: minmax(0, 1fr);
			gap: 4px;
		}
		.fields > label:not(:first-child) {
			margin-top: 8px;
		}
	}
</style>
