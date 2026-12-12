<script lang="ts">
	import type { Role } from '#lib/server/authz.ts';
	import { colorFor } from '#lib/labels.ts';
	import CheckListForm from './CheckListForm.svelte';
	import RolePill from './RolePill.svelte';

	type Candidate = {
		id: string;
		name: string;
		email: string;
		role: Role;
		/** 名前の横に添える補足（例: チーム経由で参加中） */
		note?: string;
	};

	/** 追加するユーザーをチェックボックスで選ぶフォーム。名前とメールアドレスで絞り込める */
	let { action, candidates }: { action: string; candidates: Candidate[] } = $props();
</script>

<CheckListForm
	{action}
	legend="追加するユーザー"
	unit="人"
	items={candidates}
	searchTexts={(c) => [c.name, c.email]}
	searchPlaceholder="名前・メールアドレスで絞り込む"
>
	{#snippet row(c)}
		<span class="avatar" style:--c={colorFor(c.name)}>{c.name[0]}</span>
		<span class="grid min-w-0 flex-1" style="line-height: 1.3">
			<span class="font-medium">{c.name}</span>
			<span class="truncate text-[0.8125rem] text-muted-foreground">{c.email}</span>
		</span>
		{#if c.note}<span class="text-[0.8125rem] text-muted-foreground">{c.note}</span>{/if}
		<RolePill role={c.role} />
	{/snippet}
</CheckListForm>
