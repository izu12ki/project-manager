<script lang="ts">
	import { enhance } from '#lib/forms.ts';
	import type { Role } from '#lib/server/authz.ts';
	import { colorFor } from '#lib/labels.ts';
	import RolePill from './RolePill.svelte';

	type Candidate = {
		id: string;
		name: string;
		email: string;
		role: Role;
		/** 名前の横に添える補足（例: チーム経由で参加中） */
		note?: string;
	};

	/** 候補をチェックボックスで並べ、選んだ人をまとめて追加するフォーム。選んだ人は id の値で送る */
	let { action, candidates }: { action: string; candidates: Candidate[] } = $props();

	let checked = $state<string[]>([]);
	// 追加した人は候補から消えるので、候補にいる人だけを数える
	const selected = $derived(checked.filter((id) => candidates.some((c) => c.id === id)));
	const all = $derived(selected.length === candidates.length);
</script>

<form
	method="POST"
	{action}
	use:enhance={() =>
		async ({ result, update }) => {
			if (result.type === 'success') checked = [];
			await update();
		}}
	class="grid gap-3"
>
	<fieldset>
		<legend class="label">追加するユーザー</legend>
		<ul class="picks">
			{#if candidates.length > 1}
				<li class="all">
					<label class="flex items-center gap-3 text-[0.8125rem] text-muted-foreground">
						<input
							type="checkbox"
							checked={all}
							indeterminate={selected.length > 0 && !all}
							onchange={(e) =>
								(checked = e.currentTarget.checked ? candidates.map((c) => c.id) : [])}
						/>
						すべて選ぶ（{candidates.length} 人）
					</label>
				</li>
			{/if}
			{#each candidates as c (c.id)}
				<li>
					<label class="pick">
						<input type="checkbox" name="id" value={c.id} bind:group={checked} />
						<span class="avatar" style:--c={colorFor(c.name)}>{c.name[0]}</span>
						<span class="grid min-w-0" style="line-height: 1.3">
							<span class="font-medium">{c.name}</span>
							<span class="truncate text-[0.8125rem] text-muted-foreground">{c.email}</span>
						</span>
						<span class="text-[0.8125rem] text-muted-foreground">{c.note ?? ''}</span>
						<RolePill role={c.role} />
					</label>
				</li>
			{/each}
		</ul>
	</fieldset>
	<div>
		<button type="submit" class="btn btn-outline" disabled={selected.length === 0}>
			{selected.length > 0 ? `${selected.length} 人を追加` : '追加'}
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
		display: grid;
		grid-template-columns: auto 32px minmax(0, 1fr) auto auto;
		align-items: center;
		gap: 12px;
		padding: 8px 12px;
		cursor: pointer;
	}
	.pick:hover {
		background: var(--muted);
	}
	input[type='checkbox'] {
		accent-color: var(--primary);
	}
</style>
