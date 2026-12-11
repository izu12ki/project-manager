<script lang="ts">
	import { enhance } from '#lib/forms.ts';
	import ConfirmAction from '#lib/components/ConfirmAction.svelte';
	import FormAlert from '#lib/components/FormAlert.svelte';
	import RolePill from '#lib/components/RolePill.svelte';
	import { ROLE_LABEL, colorFor } from '#lib/labels.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const deleteDescription = $derived(
		data.deleteLeaves.length > 0
			? `「${data.team.name}」を削除してよろしいですか？\n次の人がプロジェクトから外れます\n` +
					data.deleteLeaves.map((l) => `${l.userName}: ${l.projects.join('、')}`).join('\n') +
					'\n担当している課題は未割当になります。'
			: `「${data.team.name}」を削除してよろしいですか？\nプロジェクトから外れる人はいません`
	);
</script>

<section class="grid w-full max-w-[960px] gap-6">
	<div class="head">
		<div class="grid gap-1">
			<h1 class="page-title">{data.team.name}</h1>
			<p class="page-desc">チームのメンバーと、チームが入っているプロジェクト</p>
		</div>
		<ConfirmAction
			action="?/delete"
			title="チームの削除"
			description={deleteDescription}
			confirmLabel="削除する"
			triggerClass="btn btn-outline"
		>
			{#snippet trigger()}削除{/snippet}
		</ConfirmAction>
	</div>

	{#if form?.message}<FormAlert message={form.message} />{/if}

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">名前を変更</h2>
		</div>
		<form
			method="POST"
			action="?/rename"
			use:enhance
			class="grid items-end gap-3"
			style="grid-template-columns: minmax(0, 1fr) auto"
		>
			<div class="field">
				<label class="label" for="team-name">チーム名</label>
				<input
					class="input"
					id="team-name"
					name="name"
					value={data.team.name}
					maxlength="50"
					required
				/>
			</div>
			<button type="submit" class="btn btn-outline">名前を変更</button>
		</form>
	</div>

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">メンバー（{data.members.length} 名）</h2>
		</div>
		<ul class="list">
			{#each data.members as m (m.id)}
				<li class="member" class:opacity-65={m.disabled}>
					<span class="avatar" style:--c={colorFor(m.name)}>{m.name[0]}</span>
					<div class="grid min-w-0" style="line-height: 1.3">
						<span class="font-medium">{m.name}</span>
						<span class="truncate text-[0.8125rem] text-muted-foreground">{m.email}</span>
					</div>
					<RolePill role={m.role} />
					{#if m.disabled}<span class="pill pill-muted">無効</span>{/if}
					{#if m.leaves.length > 0}
						<ConfirmAction
							action="?/removeMember"
							fields={{ id: m.id }}
							title="チームから外す"
							description={`${m.name} さんは次のプロジェクトから外れます: ${m.leaves.map((p) => p.name).join('、')}\n担当している課題は未割当になります。`}
							confirmLabel="外す"
						>
							{#snippet trigger()}外す{/snippet}
						</ConfirmAction>
					{:else}
						<form method="POST" action="?/removeMember" use:enhance style="display: contents">
							<input type="hidden" name="id" value={m.id} />
							<button type="submit" class="btn btn-outline btn-sm">外す</button>
						</form>
					{/if}
				</li>
			{/each}
		</ul>
		{#if data.candidates.length > 0}
			<form
				method="POST"
				action="?/addMember"
				use:enhance
				class="grid items-end gap-3"
				style="grid-template-columns: minmax(0, 1fr) auto"
			>
				<div class="field">
					<label class="label" for="add-member">追加するユーザー</label>
					<select class="select" id="add-member" name="id">
						{#each data.candidates as u (u.id)}
							<option value={u.id}>{u.name}（{ROLE_LABEL[u.role]}）</option>
						{/each}
					</select>
				</div>
				<button type="submit" class="btn btn-outline">追加</button>
			</form>
		{/if}
	</div>

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">参加しているプロジェクト</h2>
			<p class="card-desc">プロジェクトの出し入れは各プロジェクトの設定で行います</p>
		</div>
		{#if data.projects.length === 0}
			<p class="card-desc">参加しているプロジェクトはありません</p>
		{:else}
			<ul class="list">
				{#each data.projects as p (p.key)}
					<li class="project">
						<a href={`/projects/${p.key}/settings`} class="font-medium hover:underline">
							{p.key}
						</a>
						<span class="min-w-0 truncate">{p.name}</span>
						{#if p.archived}<span class="text-[0.8125rem] text-muted-foreground">
								アーカイブ済み
							</span>{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</section>

<style>
	.head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
	}
	.list {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.member {
		display: grid;
		grid-template-columns: 32px minmax(0, 1fr) auto auto;
		align-items: center;
		gap: 12px;
		padding: 10px 0;
		border-bottom: 1px solid var(--border);
	}
	.project {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 0;
		border-bottom: 1px solid var(--border);
	}
</style>
