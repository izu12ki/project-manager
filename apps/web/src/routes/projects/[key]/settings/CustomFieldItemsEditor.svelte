<script lang="ts">
	import { ChevronDown, ChevronUp, Plus, X } from '@lucide/svelte';
	import { MAX_CUSTOM_FIELD_ITEMS } from '#lib/custom-fields.ts';

	// 選択肢の入力欄（1 行 1 つ）。送るときは itemId と itemName を同じ順で並べる（空の itemId は新しい選択肢）
	let { initial = [], label }: { initial?: { id: string; name: string }[]; label: string } =
		$props();

	let n = 0;
	const row = (id: string, name: string) => ({ key: n++, id, name });
	// 親が {#key}（保存後の選択肢）で作り直す前提なので、最初の値だけ使う
	// svelte-ignore state_referenced_locally
	let rows = $state(initial.length > 0 ? initial.map((i) => row(i.id, i.name)) : [row('', '')]);

	function move(i: number, dir: -1 | 1) {
		const j = i + dir;
		if (j < 0 || j >= rows.length) return;
		[rows[i], rows[j]] = [rows[j], rows[i]];
	}
</script>

<fieldset class="items">
	<legend class="label">選択肢</legend>
	{#each rows as r, i (r.key)}
		<div class="item">
			<input type="hidden" name="itemId" value={r.id} />
			<input
				class="input"
				name="itemName"
				aria-label={`${label} の選択肢 ${i + 1}`}
				maxlength={50}
				bind:value={r.name}
			/>
			<button
				type="button"
				class="icon-btn"
				disabled={i === 0}
				aria-label="選択肢を上へ"
				title="上へ"
				onclick={() => move(i, -1)}
			>
				<ChevronUp />
			</button>
			<button
				type="button"
				class="icon-btn"
				disabled={i === rows.length - 1}
				aria-label="選択肢を下へ"
				title="下へ"
				onclick={() => move(i, 1)}
			>
				<ChevronDown />
			</button>
			<button
				type="button"
				class="icon-btn"
				disabled={rows.length === 1}
				aria-label="選択肢を削除"
				title="削除"
				onclick={() => rows.splice(i, 1)}
			>
				<X />
			</button>
		</div>
	{/each}
	<div>
		<button
			type="button"
			class="btn btn-ghost btn-xs"
			disabled={rows.length >= MAX_CUSTOM_FIELD_ITEMS}
			onclick={() => rows.push(row('', ''))}
		>
			<Plus />選択肢を追加
		</button>
	</div>
	<p class="hint">1 つ以上、100 個まで。名前に「,」は使えません</p>
</fieldset>

<style>
	.items {
		display: grid;
		gap: 6px;
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}
	.item {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto auto auto;
		align-items: center;
		gap: 2px;
	}
	.item .input {
		margin-right: 4px;
	}
</style>
