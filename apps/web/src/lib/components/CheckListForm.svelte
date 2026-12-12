<script lang="ts" generics="T extends { id: string }">
	import type { Snippet } from 'svelte';
	import { enhance } from '#lib/forms.ts';
	import { matchesSearch } from '#lib/search-text.ts';

	/**
	 * 候補をチェックボックスで並べ、選んだものをまとめて追加するフォーム。選んだものは id の値で送る。
	 * 絞り込みの欄を付け、一度に並べるのは SHOW_MAX 件まで（数百件でも画面と描画を重くしない）
	 */
	let {
		action,
		legend,
		unit,
		items,
		searchTexts,
		searchPlaceholder,
		row
	}: {
		action: string;
		/** 一覧の見出し（追加するユーザー など） */
		legend: string;
		/** 数える単位（人・チーム） */
		unit: string;
		items: T[];
		/** 絞り込みで照らし合わせる文字（名前・メールアドレスなど） */
		searchTexts: (item: T) => string[];
		searchPlaceholder: string;
		row: Snippet<[T]>;
	} = $props();

	const SHOW_MAX = 50;

	let query = $state('');
	let checked = $state<string[]>([]);

	const checkedSet = $derived(new Set(checked));
	// 追加したものは候補から消えるので、候補にあるものだけを数えて送る
	const selected = $derived.by(() => {
		const ids = new Set(items.map((i) => i.id));
		return checked.filter((id) => ids.has(id));
	});
	const matches = $derived(items.filter((i) => matchesSearch(query, ...searchTexts(i))));
	const shown = $derived(matches.slice(0, SHOW_MAX));
	const checkedMatches = $derived(matches.filter((i) => checkedSet.has(i.id)).length);

	function toggle(id: string, on: boolean) {
		checked = on ? [...checked, id] : checked.filter((c) => c !== id);
	}
	function toggleMatches(on: boolean) {
		const ids = new Set(matches.map((i) => i.id));
		checked = on
			? [...checked.filter((id) => !ids.has(id)), ...ids]
			: checked.filter((id) => !ids.has(id));
	}
</script>

<form
	method="POST"
	{action}
	use:enhance={() =>
		async ({ result, update }) => {
			if (result.type === 'success') {
				checked = [];
				query = '';
			}
			await update();
		}}
	class="grid gap-3"
>
	{#each selected as id (id)}<input type="hidden" name="id" value={id} />{/each}
	<fieldset>
		<legend class="label">{legend}</legend>
		<input
			type="search"
			class="input mb-2"
			aria-label={`${legend}を絞り込む`}
			placeholder={searchPlaceholder}
			bind:value={query}
			onkeydown={(e) => {
				// Enter で追加のフォームを送らない
				if (e.key === 'Enter') e.preventDefault();
			}}
		/>
		<ul class="picks">
			{#if matches.length > 1}
				<li class="all">
					<label class="flex items-center gap-3 text-[0.8125rem] text-muted-foreground">
						<input
							type="checkbox"
							checked={checkedMatches === matches.length}
							indeterminate={checkedMatches > 0 && checkedMatches < matches.length}
							onchange={(e) => toggleMatches(e.currentTarget.checked)}
						/>
						{query.trim()
							? `一致した ${matches.length} ${unit}をすべて選ぶ`
							: `すべて選ぶ（${matches.length} ${unit}）`}
					</label>
				</li>
			{/if}
			{#each shown as item (item.id)}
				<li>
					<label class="pick">
						<input
							type="checkbox"
							value={item.id}
							checked={checkedSet.has(item.id)}
							onchange={(e) => toggle(item.id, e.currentTarget.checked)}
						/>
						{@render row(item)}
					</label>
				</li>
			{:else}
				<li class="note">一致する候補はありません</li>
			{/each}
			{#if matches.length > shown.length}
				<li class="note">
					{matches.length} 件のうち {shown.length} 件を表示しています。絞り込むと、ほかの候補も出ます
				</li>
			{/if}
		</ul>
	</fieldset>
	<div>
		<button type="submit" class="btn btn-outline" disabled={selected.length === 0}>
			{selected.length > 0 ? `${selected.length} ${unit}を追加` : '追加'}
		</button>
	</div>
</form>

<style>
	fieldset {
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}
	legend {
		padding: 0;
		margin-bottom: 8px;
	}
	.picks {
		max-height: 320px;
		margin: 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
		border: 1px solid var(--border);
		border-radius: var(--radius-sm);
	}
	.picks li + li {
		border-top: 1px solid var(--border);
	}
	/* 候補が多くてスクロールしても、すべて選ぶを上に残す */
	.all {
		position: sticky;
		top: 0;
		z-index: 1;
		padding: 8px 12px;
		background: var(--card);
	}
	.all label {
		cursor: pointer;
	}
	.pick {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 48px;
		padding: 8px 12px;
		cursor: pointer;
	}
	.pick:hover {
		background: var(--muted);
	}
	.note {
		padding: 8px 12px;
		font-size: 0.8125rem;
		color: var(--muted-foreground);
	}
	input[type='checkbox'] {
		flex-shrink: 0;
		accent-color: var(--primary);
	}
</style>
