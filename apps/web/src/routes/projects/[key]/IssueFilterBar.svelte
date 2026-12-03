<script lang="ts">
	import { Search } from '@lucide/svelte';
	import { tick, untrack, type Snippet } from 'svelte';
	import MeFilterButton from '#lib/components/MeFilterButton.svelte';
	import MultiSelect from '#lib/components/MultiSelect.svelte';
	import { detailFilterCount, type DueKind, type ListFilters } from '#lib/issue-filters.ts';
	import { isDefaultIssueSort, type IssueSort } from '#lib/issue-sort.ts';
	import { PRIORITIES, PRIORITY_LABEL, milestoneLabel, type StatusDef } from '#lib/labels.ts';

	/**
	 * 課題一覧の絞り込み（GET のフォーム）。選ぶたびに絞り込み直す。
	 * 同じ項目は同じ名前で繰り返して送る（#lib/issue-filters.ts の parseListFilters が読む）
	 */
	interface Props {
		filters: ListFilters;
		statuses: StatusDef[];
		issueTypes: { id: string; name: string }[];
		categories: { id: string; name: string }[];
		milestones: { id: string; name: string; releaseDate: string | null; completedAt: unknown }[];
		/** 担当者・登録者の候補（プロジェクトの参加者） */
		people: { id: string; name: string }[];
		/** 自分が候補にいるときの自分の ID（「自分」のボタンを出す） */
		me: string | undefined;
		sort: IssueSort;
		/** 右上に出す件数の文 */
		countText: string;
		/** 件数の右に置くもの（CSV 出力のボタン） */
		actions?: Snippet;
	}
	let {
		filters,
		statuses,
		issueTypes,
		categories,
		milestones,
		people,
		me,
		sort,
		countText,
		actions
	}: Props = $props();

	let form: HTMLFormElement;

	const statusOptions = $derived<[string, string][]>([
		['all', 'すべて'],
		...statuses.map((s): [string, string] => [s.key, s.name]),
		['open', '完了以外']
	]);
	const statusChecked = (value: string) =>
		filters.statuses ? filters.statuses.includes(value) : value === 'all';

	/**
	 * ステータスのチップの排他。「すべて」「完了以外」を選ぶとほかを外し、個々のステータスを選ぶと「すべて」「完了以外」を外す。
	 * 何も選ばれなくなったら「すべて」にする。フォームの change（この後に来る）が送る前に、チェックを直しておく
	 */
	function onStatusChange(e: Event & { currentTarget: HTMLInputElement }) {
		const input = e.currentTarget;
		const boxes = [...form.querySelectorAll<HTMLInputElement>('input[name="status"]')];
		const special = (v: string) => v === 'all' || v === 'open';
		if (input.checked)
			for (const b of boxes)
				if (b !== input && (special(input.value) || special(b.value))) b.checked = false;
		if (!boxes.some((b) => b.checked)) {
			const all = boxes.find((b) => b.value === 'all');
			if (all) all.checked = true;
		}
	}

	const noneOption = (label: string) => ({ value: 'none', label });
	const typeOptions = $derived([
		noneOption('未設定'),
		...issueTypes.map((t) => ({ value: t.id, label: t.name }))
	]);
	const categoryOptions = $derived([
		noneOption('未設定'),
		...categories.map((c) => ({ value: c.id, label: c.name }))
	]);
	const milestoneOptions = $derived([
		noneOption('未設定'),
		...milestones.map((m) => ({
			value: m.id,
			label: `${milestoneLabel(m)}${m.completedAt ? '（完了）' : ''}`
		}))
	]);
	const peopleOptions = $derived(people.map((u) => ({ value: u.id, label: u.name })));
	const priorityOptions = PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }));

	// 「自分」のボタンで足し外しする選択。絞り込み直すと（filters が変わると）URL の値に戻る
	let assigneeSel = $derived(filters.assigneeIds ?? []);
	let reporterSel = $derived(filters.reporterIds ?? []);

	/** 選択に自分を足す（もう一度押すと外す）。画面に反映してから絞り込み直す */
	async function toggleMe(list: string[], set: (v: string[]) => void) {
		if (!me) return;
		set(list.includes(me) ? list.filter((v) => v !== me) : [...list, me]);
		await tick();
		form.requestSubmit();
	}

	/** 「期間を指定」以外を選んだら、日付欄を送らない（フォームの change がこの後に送る） */
	function onDueChange(e: Event & { currentTarget: HTMLSelectElement }) {
		const off = e.currentTarget.value !== 'range';
		for (const name of ['dueFrom', 'dueTo']) {
			const input = form.elements.namedItem(name);
			if (input instanceof HTMLInputElement) input.disabled = off;
		}
	}

	const DUE_OPTIONS: [DueKind | '', string][] = [
		['', '指定なし'],
		['overdue', '期限切れ'],
		['week', '今週中'],
		['month', '今月中'],
		['range', '期間を指定'],
		['none', '未設定']
	];

	// 「詳細な条件」は、そこで絞っている間は開いて出す（サーバーで組み立てる時から）。
	// 開いている間に条件を外しても閉じない（閉じるのはユーザーだけ）
	const detailCount = $derived(detailFilterCount(filters));
	let detailsOpen = $state(untrack(() => detailCount > 0));
	$effect.pre(() => {
		if (detailCount > 0) detailsOpen = true;
	});

	// 日付欄をキーボードで打つ間は絞り込み直さない（ブラウザは年・月・日を 1 桁打つたびに、日付として成り立てば
	// change を出す）。欄を離れたときか Enter で絞り込む。カレンダーから選んだときは、ほかの欄と同じくすぐ絞り込む
	let typingDate = false;
	let dateChanged = false;
	function onDateKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			typingDate = dateChanged = false;
			form.requestSubmit();
		} else if (e.key !== 'Tab') {
			typingDate = true;
		}
	}
	function onDateChange(e: Event) {
		if (!typingDate) return;
		// フォームの change（絞り込み直し）まで届かせない
		e.stopPropagation();
		dateChanged = true;
	}
	function onDateBlur() {
		typingDate = false;
		if (dateChanged) {
			dateChanged = false;
			form.requestSubmit();
		}
	}
</script>

<!-- 絞り込み直しても、スクロール位置と操作中の欄のフォーカスはそのまま（SvelteKit は既定では遷移のたびにフォーカスを外す。
     読み込み中に日付欄で打ち始めると、外れたときの blur で打ちかけの日付のまま絞り込んでしまう） -->
<form
	method="GET"
	class="grid gap-3"
	data-sveltekit-reset="false"
	bind:this={form}
	onchange={() => form.requestSubmit()}
>
	<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
		<div class="status-chips" role="group" aria-labelledby="filter-status">
			<span class="label text-[0.8125rem]" id="filter-status">ステータス</span>
			{#each statusOptions as [value, label] (value)}
				<label class="status-chip">
					<input
						type="checkbox"
						name="status"
						{value}
						checked={statusChecked(value)}
						onchange={onStatusChange}
					/>
					{label}
				</label>
			{/each}
		</div>
		<div class="ml-auto flex items-center gap-3">
			<span class="text-[0.8125rem] text-muted-foreground tabular-nums">{countText}</span>
			{@render actions?.()}
		</div>
	</div>
	<div class="flex flex-wrap items-end gap-3">
		{#if issueTypes.length > 0}
			<div class="field w-36 gap-1.5">
				<span class="label text-[0.8125rem]" id="filter-type-label">種別</span>
				<MultiSelect
					id="filter-type"
					name="type"
					options={typeOptions}
					selected={filters.typeIds ?? []}
					placeholder="すべて"
				/>
			</div>
		{/if}
		{#if categories.length > 0}
			<div class="field w-36 gap-1.5">
				<span class="label text-[0.8125rem]" id="filter-category-label">カテゴリー</span>
				<MultiSelect
					id="filter-category"
					name="category"
					options={categoryOptions}
					selected={filters.categoryIds ?? []}
					placeholder="すべて"
				/>
			</div>
		{/if}
		{#if milestones.length > 0}
			<div class="field w-44 gap-1.5">
				<span class="label text-[0.8125rem]" id="filter-milestone-label">マイルストーン</span>
				<MultiSelect
					id="filter-milestone"
					name="milestone"
					options={milestoneOptions}
					selected={filters.milestoneIds ?? []}
					placeholder="すべて"
				/>
			</div>
		{/if}
		<div class="field gap-1.5">
			<span class="label text-[0.8125rem]" id="filter-assignee-label">担当者</span>
			<div class="flex items-center gap-1.5">
				<div class="w-36">
					<MultiSelect
						id="filter-assignee"
						name="assignee"
						options={[noneOption('未割当'), ...peopleOptions]}
						bind:selected={assigneeSel}
						placeholder="すべて"
					/>
				</div>
				{#if me}
					<MeFilterButton
						pressed={assigneeSel.includes(me)}
						onclick={() => toggleMe(assigneeSel, (v) => (assigneeSel = v))}
					/>
				{/if}
			</div>
		</div>
		<div class="field w-28 gap-1.5">
			<span class="label text-[0.8125rem]" id="filter-priority-label">優先度</span>
			<MultiSelect
				id="filter-priority"
				name="priority"
				options={priorityOptions}
				selected={filters.priorities ?? []}
				placeholder="すべて"
			/>
		</div>
		<div class="field min-w-40 flex-1 basis-40 gap-1.5 sm:max-w-80">
			<label class="label text-[0.8125rem]" for="filter-q">キーワード</label>
			<div class="search">
				<Search size={16} class="search-icon" />
				<input
					class="input"
					id="filter-q"
					name="q"
					type="search"
					maxlength={200}
					placeholder="キーワードを入力"
					title="タイトル・本文・コメント・課題キーから探します"
					value={filters.q ?? ''}
				/>
			</div>
		</div>
	</div>
	<details class="filter-details" bind:open={detailsOpen}>
		<summary class="text-[0.8125rem]">
			詳細な条件{detailCount > 0 ? `（${detailCount}）` : ''}
		</summary>
		<div class="flex flex-wrap items-end gap-3 pt-2">
			<div class="field gap-1.5">
				<span class="label text-[0.8125rem]" id="filter-reporter-label">登録者</span>
				<div class="flex items-center gap-1.5">
					<div class="w-36">
						<MultiSelect
							id="filter-reporter"
							name="reporter"
							options={peopleOptions}
							bind:selected={reporterSel}
							placeholder="すべて"
						/>
					</div>
					{#if me}
						<MeFilterButton
							pressed={reporterSel.includes(me)}
							label="自分が登録した課題だけ表示"
							offLabel="自分が登録した課題の絞り込みを外す"
							onclick={() => toggleMe(reporterSel, (v) => (reporterSel = v))}
						/>
					{/if}
				</div>
			</div>
			<div class="field gap-1.5">
				<label class="label text-[0.8125rem]" for="filter-due">期限日</label>
				<div class="flex flex-wrap items-center gap-1.5">
					<!-- 選択は value で表す（option の selected 属性だけでは、ユーザーが選んだ後の表示が URL に戻らない） -->
					<select
						class="select w-32"
						id="filter-due"
						name="due"
						value={filters.due?.kind ?? ''}
						onchange={onDueChange}
					>
						{#each DUE_OPTIONS as [value, label] (value)}
							<option {value}>{label}</option>
						{/each}
					</select>
					{#if filters.due?.kind === 'range'}
						<input
							class="input w-40"
							type="date"
							name="dueFrom"
							aria-label="期限日の開始"
							value={filters.due.from ?? ''}
							onkeydown={onDateKeydown}
							onchange={onDateChange}
							onblur={onDateBlur}
						/>
						<span aria-hidden="true">〜</span>
						<input
							class="input w-40"
							type="date"
							name="dueTo"
							aria-label="期限日の終了"
							value={filters.due.to ?? ''}
							onkeydown={onDateKeydown}
							onchange={onDateChange}
							onblur={onDateBlur}
						/>
					{/if}
				</div>
			</div>
		</div>
	</details>
	{#if filters.unscheduled}
		<input type="hidden" name="dates" value="none" />
	{/if}
	{#if !isDefaultIssueSort(sort)}
		<input type="hidden" name="sort" value={sort.key} />
		<input type="hidden" name="order" value={sort.order} />
	{/if}
	<noscript><button type="submit" class="btn btn-outline w-fit">絞り込む</button></noscript>
</form>

<style>
	.status-chips {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
	}
	.status-chips .label {
		margin-right: 8px;
	}
	.status-chip {
		position: relative;
		display: inline-flex;
		align-items: center;
		height: 1.75rem;
		padding: 0 12px;
		border-radius: var(--radius-pill);
		font-size: 0.8125rem;
		white-space: nowrap;
		cursor: pointer;
	}
	.status-chip:hover {
		background: var(--accent);
	}
	.status-chip:has(input:checked) {
		background: var(--primary);
		color: var(--primary-foreground);
		font-weight: 600;
	}
	.status-chip:has(input:focus-visible) {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	/* 丸いボタンだけを見せる。チェックボックスはキーボードで選べるよう、消さずに見えなくする */
	.status-chip input {
		position: absolute;
		inset: 0;
		margin: 0;
		opacity: 0;
		pointer-events: none;
	}
	.search {
		position: relative;
	}
	.search :global(.search-icon) {
		position: absolute;
		left: 10px;
		top: 50%;
		transform: translateY(-50%);
		color: var(--muted-foreground);
		pointer-events: none;
	}
	.search .input {
		padding-left: 32px;
	}
	.filter-details summary {
		width: fit-content;
		color: var(--muted-foreground);
		cursor: pointer;
	}
	.filter-details summary:hover {
		color: var(--foreground);
	}
</style>
