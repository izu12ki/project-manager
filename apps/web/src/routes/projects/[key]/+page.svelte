<script lang="ts">
	import {
		ArrowDown,
		ArrowUp,
		ArrowUpDown,
		CornerDownRight,
		Download,
		Flag,
		Inbox,
		ListChecks,
		SearchX,
		Trash2
	} from '@lucide/svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { afterNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import IssueTypeTag from '#lib/components/IssueTypeTag.svelte';
	import {
		BULK_EDIT_MAX,
		BULK_EDIT_OVER_LIMIT,
		pickAllInto,
		selectionScope
	} from '#lib/issue-bulk-edit.ts';
	import { isDefaultListFilters } from '#lib/issue-filters.ts';
	import Pager from '#lib/components/Pager.svelte';
	import PriorityPill from '#lib/components/PriorityPill.svelte';
	import StatusPill from '#lib/components/StatusPill.svelte';
	import { nextIssueSort, withIssueSort, type IssueSortKey } from '#lib/issue-sort.ts';
	import { formatDate, formatDateTime, formatDue, isDueAlert } from '#lib/labels.ts';
	import { ISSUE_PAGE_SIZE, lastPage, withPage } from '#lib/pagination.ts';
	import IssueBulkEdit from './IssueBulkEdit.svelte';
	import IssueExport from './IssueExport.svelte';
	import IssueFilterBar from './IssueFilterBar.svelte';
	import { bulkEditNumbers } from './issue-bulk-edit.remote';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let exporter: IssueExport | undefined = $state();
	let editor: IssueBulkEdit | undefined = $state();

	// まとめて操作。選んだ課題の番号はページを移っても残し、絞り込み（ページ・並び順以外）が変わったら外す。
	// 別のプロジェクトに移ったとき（同じ画面の部品が使い回される）は、まとめて操作もやめる
	let bulkMode = $state(false);
	const selected = new SvelteSet<number>();
	let scope = selectionScope(page.url);
	afterNavigate(({ from, to }) => {
		if (!to) return;
		if (from && from.url.pathname !== to.url.pathname) bulkMode = false;
		const next = selectionScope(to.url);
		if (next !== scope) {
			scope = next;
			selected.clear();
			pickError = '';
			editor?.discard();
		}
	});
	let pickingAll = $state(false);
	let pickError = $state('');
	const canBulkEdit = $derived(data.canBulkEdit && !data.project.archivedAt);
	const pageNumbers = $derived(data.issues.map((i) => i.number));
	const allOnPage = $derived(pageNumbers.length > 0 && pageNumbers.every((n) => selected.has(n)));
	const full = $derived(selected.size >= BULK_EDIT_MAX);
	const toggle = (n: number, on: boolean) => {
		if (!on) selected.delete(n);
		else if (!full) selected.add(n);
	};
	const togglePage = (on: boolean) => {
		for (const n of pageNumbers) toggle(n, on);
	};
	async function pickAll() {
		pickingAll = true;
		pickError = '';
		const key = data.project.key;
		const search = page.url.search;
		try {
			// 取っている間に絞り込みを変えたら、古い条件の番号で埋めない
			await pickAllInto(
				selected,
				async () => (await bulkEditNumbers({ key, search })).numbers,
				() => scope
			);
		} catch (err) {
			const { status, body } = (err ?? {}) as { status?: number; body?: { message?: string } };
			pickError =
				status === 400 && body?.message
					? body.message
					: '課題を選べませんでした。もう一度お試しください';
		} finally {
			pickingAll = false;
		}
	}
	const endBulk = () => {
		editor?.discard();
		bulkMode = false;
		selected.clear();
		pickError = '';
	};
	const base = $derived(`/projects/${data.project.key}`);
	// 既定（完了以外）と違う絞り込みがあるか
	const filtering = $derived(!isDefaultListFilters(data.filters));
	// 「自分」のボタンは、自分が担当者の候補にいるときだけ出す
	const me = $derived(
		data.assignees.some((u) => u.id === data.user?.id) ? data.user?.id : undefined
	);
	// 「日付なし」の絞り込みだけを外す（タイムラインから来たとき）
	const withDatesHref = $derived(
		base +
			withPage(new URLSearchParams([...page.url.searchParams].filter(([k]) => k !== 'dates')), 1)
	);
	// 並べ替えても絞り込みは残し、絞り込みを変えても並びは残す
	const sortHref = (key: IssueSortKey) =>
		base + withIssueSort(page.url.searchParams, nextIssueSort(data.sort, key));
	const clearFiltersHref = $derived(base + withIssueSort(new URLSearchParams(), data.sort));
	const last = $derived(lastPage(data.total, ISSUE_PAGE_SIZE));
	const pageHref = (p: number) => base + withPage(page.url.searchParams, p);
	const firstShown = $derived((data.page - 1) * ISSUE_PAGE_SIZE + 1);
	const count = (n: number) => n.toLocaleString('ja-JP');
	const countText = $derived(
		last > 1
			? `${count(data.total)} 件中 ${count(firstShown)}〜${count(firstShown + data.issues.length - 1)} 件`
			: `${count(data.total)} 件`
	);
	// キーは 0.8125rem の等幅フォント（JetBrains Mono は 1 文字 0.6em）で出す。
	// プロジェクトのキーは 25 文字まであるので、いちばん長い課題キーが 1 行に収まる幅をキー列に取る。
	// 16px はセルの左右の余白、2px は丸めの誤差の分
	const keyColumnWidth = $derived.by(() => {
		const maxNumber = data.issues.reduce((max, i) => Math.max(max, i.number), 0);
		const chars = `${data.project.key}-${maxNumber}`.length;
		return `max(96px, calc(${chars} * 0.6 * 0.8125rem + 18px))`;
	});
</script>

{#snippet sortHeader(key: IssueSortKey, label: string)}
	{@const active = data.sort.key === key}
	<span
		role="columnheader"
		aria-sort={active ? (data.sort.order === 'asc' ? 'ascending' : 'descending') : 'none'}
	>
		<a
			href={sortHref(key)}
			class="sort"
			class:active
			data-sveltekit-noscroll
			data-sveltekit-keepfocus
			title={`${label}で並べ替え`}
		>
			{label}
			{#if !active}
				<ArrowUpDown size={12} class="sort-icon" aria-hidden="true" />
			{:else if data.sort.order === 'asc'}
				<ArrowUp size={12} class="sort-icon" aria-hidden="true" />
			{:else}
				<ArrowDown size={12} class="sort-icon" aria-hidden="true" />
			{/if}
		</a>
	</span>
{/snippet}

<!-- 絞り込みのフォームの中に置くので type="button"（押してもフォームを送らない） -->
{#snippet actions()}
	{#if canBulkEdit && !bulkMode}
		<button type="button" class="btn btn-outline btn-sm" onclick={() => (bulkMode = true)}>
			<ListChecks size={14} aria-hidden="true" />
			まとめて操作
		</button>
	{/if}
	{#if data.canExport}
		<button type="button" class="btn btn-outline btn-sm" onclick={() => exporter?.open()}>
			<Download size={14} aria-hidden="true" />
			CSV 出力
		</button>
	{/if}
{/snippet}

<section class="grid gap-4">
	<IssueFilterBar
		filters={data.filters}
		statuses={data.statuses}
		issueTypes={data.issueTypes}
		categories={data.categories}
		milestones={data.milestones}
		people={data.assignees}
		{me}
		sort={data.sort}
		{countText}
		actions={(data.canExport || canBulkEdit) && data.total > 0 ? actions : undefined}
	/>
	{#if data.canExport}
		<IssueExport bind:this={exporter} project={data.project} total={data.total} />
	{/if}
	{#if canBulkEdit}
		<IssueBulkEdit
			bind:this={editor}
			projectKey={data.project.key}
			statuses={data.statuses}
			issueTypes={data.issueTypes}
			assignees={data.assignees}
			categories={data.categories}
			milestones={data.milestones}
			onWritten={(numbers) => {
				for (const n of numbers) selected.delete(n);
			}}
		/>
	{/if}

	{#if data.filters.unscheduled}
		<p class="hint">
			開始日と期限日が未設定の課題（タイムラインに表示されない課題）だけを表示しています。
			<a href={withDatesHref} class="link">日付の絞り込みを解除</a>
		</p>
	{/if}

	{#if data.issues.length === 0}
		<div class="empty">
			<span class="empty-icon">
				{#if filtering}<SearchX />{:else}<Inbox />{/if}
			</span>
			<div class="grid gap-1">
				<div class="empty-title">
					{filtering ? '条件に一致する課題はありません' : '完了以外の課題はありません'}
				</div>
				<div class="text-muted-foreground">
					{filtering
						? '絞り込み条件を変更してください'
						: data.project.archivedAt
							? 'このプロジェクトはアーカイブ済みです'
							: '完了した課題は「すべて」で表示できます。新しい課題は右上の「新規課題」から起票できます'}
				</div>
			</div>
			{#if filtering}<a href={clearFiltersHref} class="btn btn-outline">絞り込みを解除</a>{/if}
		</div>
	{:else}
		<div
			class="grid-table"
			style:--key-col={keyColumnWidth}
			style:--pick-col={bulkMode ? '32px' : '0px'}
			style="--cols: {bulkMode
				? 'var(--pick-col) '
				: ''}var(--key-col) minmax(240px, 1fr) 120px 80px 128px 128px 76px 76px var(--stamp-col) var(--stamp-col)"
		>
			<!-- 列の幅の合計と行の左右の余白（16px）。キー列が 96px より広がった分だけ、表の最小幅も広げる。
			     サイドバーを開いた 1440px 幅の画面で、横にスクロールせずに収まる。まとめて操作中はチェックの列の分も広げる -->
			<div
				role="table"
				aria-label="課題一覧"
				style="min-width: calc(var(--pick-col) + var(--key-col) + 864px + 2 * var(--stamp-col))"
			>
				<div role="row" class="grid-table-head">
					{#if bulkMode}
						<span role="columnheader" class="pick">
							<input
								type="checkbox"
								aria-label="このページの課題をすべて選択"
								checked={allOnPage}
								onchange={(e) => togglePage(e.currentTarget.checked)}
							/>
						</span>
					{/if}
					{@render sortHeader('number', 'キー')}
					<span role="columnheader">タイトル</span>
					<span role="columnheader">ステータス</span>
					<span role="columnheader">優先度</span>
					<span role="columnheader">担当者</span>
					<span role="columnheader">マイルストーン</span>
					{@render sortHeader('start', '開始日')}
					{@render sortHeader('due', '期限')}
					{@render sortHeader('created', '登録日')}
					{@render sortHeader('updated', '更新日')}
				</div>
				<!-- セルの見た目は layout.css の .issue-row の規則で付ける（HTML を小さくするため） -->
				{#each data.issues as i (i.number)}
					{@const assignees = i.assigneeNames.join('、')}
					<div role="row" class="issue-row">
						{#if bulkMode}
							<span role="cell" class="pick">
								<input
									type="checkbox"
									aria-label={`${data.project.key}-${i.number} を選択`}
									checked={selected.has(i.number)}
									disabled={full && !selected.has(i.number)}
									onchange={(e) => toggle(i.number, e.currentTarget.checked)}
								/>
							</span>
						{/if}
						<span role="cell" class="key">{data.project.key}-{i.number}</span>
						<span role="cell" class="main">
							{#if i.parentNumber !== null}
								<span class="parent" title={`${data.project.key}-${i.parentNumber} の子課題`}>
									<CornerDownRight size={14} />{i.parentNumber}
								</span>
							{/if}
							{#if i.typeName}<IssueTypeTag name={i.typeName} color={i.typeColor} />{/if}
							<a href={`${base}/issues/${i.number}`} class="title">{i.title}</a>
							{#if i.categoryNames.length > 0}
								<span class="tags">
									{#each i.categoryNames as c, n (n)}<span class="tag">{c}</span>{/each}
								</span>
							{/if}
						</span>
						<span role="cell"><StatusPill status={i.status} /></span>
						<span role="cell"><PriorityPill priority={i.priority} /></span>
						<span role="cell" class={[assignees && 'who']} title={assignees || undefined}>
							{assignees || '未割当'}
						</span>
						<span role="cell" class="milestone">
							{#if i.milestoneName}<Flag size={14} class="shrink-0" /><span class="truncate">
									{i.milestoneName}
								</span>{:else}—{/if}
						</span>
						<span role="cell" class="date">{formatDue(i.startDate)}</span>
						<span role="cell" class={['date', isDueAlert(i.dueDate, i.status) && 'overdue']}>
							{formatDue(i.dueDate)}
						</span>
						<span role="cell" class="date" title={formatDateTime(i.createdAt)}>
							{formatDate(i.createdAt)}
						</span>
						<span role="cell" class="date" title={formatDateTime(i.updatedAt)}>
							{formatDate(i.updatedAt)}
						</span>
					</div>
				{/each}
			</div>
		</div>
		<Pager current={data.page} {last} href={pageHref} />
	{/if}

	{#if bulkMode}
		<div class="bulk-bar" role="region" aria-label="まとめて操作">
			<span class="tabular-nums">{count(selected.size)} 件を選択中</span>
			{#if allOnPage && data.total > data.issues.length && selected.size < data.total}
				{#if data.total > BULK_EDIT_MAX}
					<span class="text-muted-foreground">{BULK_EDIT_OVER_LIMIT}</span>
				{:else}
					<button type="button" class="link" disabled={pickingAll} onclick={pickAll}>
						条件に一致する {count(data.total)} 件すべてを選ぶ
					</button>
				{/if}
			{:else if full}
				<span class="text-muted-foreground">{BULK_EDIT_OVER_LIMIT}</span>
			{/if}
			{#if selected.size > 0}
				<button type="button" class="link" onclick={() => selected.clear()}>選択を解除</button>
			{/if}
			{#if pickError}<span class="text-destructive" role="alert">{pickError}</span>{/if}
			<span class="bulk-actions">
				<button
					type="button"
					class="btn btn-primary btn-sm"
					disabled={selected.size === 0}
					onclick={() => editor?.open([...selected])}
				>
					選択中の課題を編集
				</button>
				<button type="button" class="btn btn-outline btn-sm" onclick={endBulk}>終了</button>
			</span>
		</div>
	{/if}

	{#if data.deletedIssues.length > 0}
		<details class="deleted">
			<summary class="text-[0.8125rem] text-muted-foreground">
				<Trash2 size={14} />削除した課題 {data.deletedIssues.length} 件
			</summary>
			<ul>
				{#each data.deletedIssues as d (d.number)}
					<li>
						<span class="mono shrink-0 text-[0.8125rem] whitespace-nowrap text-muted-foreground">
							{data.project.key}-{d.number}
						</span>
						<a href={`${base}/issues/${d.number}`} class="min-w-0 truncate">{d.title}</a>
						<span class="ml-auto shrink-0 text-xs text-muted-foreground">
							{d.deletedByName ?? '—'} が {d.deletedAt ? formatDateTime(d.deletedAt) : ''} に削除
						</span>
					</li>
				{/each}
			</ul>
		</details>
	{/if}
</section>

<style>
	.deleted summary {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		cursor: pointer;
	}
	.deleted ul {
		display: grid;
		margin: 8px 0 0;
		padding: 0;
		list-style: none;
		border-top: 1px solid var(--border);
	}
	.deleted li {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 40px;
		border-bottom: 1px solid var(--border);
	}
	/* まとめて操作のチェック。タイトルのリンクは行全体を覆うので（layout.css の .title::after）、その上に出す */
	.pick {
		position: relative;
		z-index: 1;
		display: flex;
		align-items: center;
	}
	.pick input {
		width: 16px;
		height: 16px;
		accent-color: var(--primary);
	}
	.bulk-bar {
		position: sticky;
		bottom: 12px;
		z-index: 2;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 16px;
		padding: 10px 12px 10px 16px;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--card);
		box-shadow: 0 8px 24px rgb(0 0 0 / 0.12);
		font-size: 0.875rem;
	}
	.bulk-bar .link {
		cursor: pointer;
	}
	.bulk-bar .link:disabled {
		cursor: progress;
	}
	.bulk-actions {
		display: flex;
		gap: 8px;
		margin-left: auto;
	}
	/* 登録日・更新日（2026/11/22）の列。文字サイズの設定に合わせて広げる */
	.grid-table {
		--stamp-col: 6rem;
	}
	.sort {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		white-space: nowrap;
		border-radius: var(--radius-sm);
	}
	.sort:hover,
	.sort.active {
		color: var(--foreground);
	}
	.sort :global(.sort-icon) {
		flex-shrink: 0;
	}
	.sort:not(.active) :global(.sort-icon) {
		opacity: 0.45;
	}
	.sort:hover :global(.sort-icon) {
		opacity: 1;
	}
</style>
