<script lang="ts">
	import { enhance } from '#lib/forms.ts';
	import FormAlert from '#lib/components/FormAlert.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<section class="grid w-full max-w-[960px] gap-6">
	<div class="grid gap-1">
		<h1 class="page-title">チーム</h1>
		<p class="page-desc">
			チームに入れたメンバーは、そのチームが入っているプロジェクトの参加者になります
		</p>
	</div>

	{#if form?.message}<FormAlert message={form.message} />{/if}

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">チームを作成</h2>
		</div>
		<form
			method="POST"
			action="?/create"
			use:enhance
			class="grid items-end gap-3"
			style="grid-template-columns: minmax(0, 1fr) auto"
		>
			<div class="field">
				<label class="label" for="team-name">チーム名</label>
				<input class="input" id="team-name" name="name" maxlength="50" required />
			</div>
			<button type="submit" class="btn btn-primary">チームを作成</button>
		</form>
	</div>

	<div class="card">
		{#if data.teams.length === 0}
			<p class="card-desc">チームはまだありません</p>
		{:else}
			<ul class="list">
				{#each data.teams as t (t.id)}
					<li class="team">
						<a href={`/admin/teams/${t.id}`} class="font-medium">{t.name}</a>
						<span class="text-[0.8125rem] text-muted-foreground">{t.memberCount} 名</span>
						<span class="text-[0.8125rem] text-muted-foreground">
							プロジェクト {t.projectCount}
						</span>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</section>

<style>
	.list {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.team {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto auto;
		align-items: center;
		gap: 16px;
		padding: 10px 0;
		border-bottom: 1px solid var(--border);
	}
	.team a:hover {
		text-decoration: underline;
	}
</style>
