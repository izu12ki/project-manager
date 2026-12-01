<script lang="ts">
	import type { SubmitFunction } from '$app/forms';
	import { ChevronDown, ChevronUp, Pencil, SquarePen } from '@lucide/svelte';
	import ConfirmAction from '#lib/components/ConfirmAction.svelte';
	import {
		CUSTOM_FIELD_TYPES,
		CUSTOM_FIELD_TYPE_LABEL,
		MAX_CUSTOM_FIELDS,
		hasItems,
		type CustomFieldDef,
		type CustomFieldType
	} from '#lib/custom-fields.ts';
	import { enhance } from '#lib/forms.ts';
	import CustomFieldItemsEditor from './CustomFieldItemsEditor.svelte';

	let {
		customFields,
		issueTypes,
		writable
	}: {
		customFields: CustomFieldDef[];
		issueTypes: { id: string; name: string }[];
		writable: boolean;
	} = $props();

	/** 追加フォームの形式（選択肢の入力欄を出すかどうか）。追加できたら初期に戻す */
	let newType = $state<CustomFieldType>('text');
	/** 追加できたら選択肢の入力欄を作り直す */
	let addCount = $state(0);
	const trackAdd: SubmitFunction =
		() =>
		async ({ result, update }) => {
			await update();
			if (result.type === 'success') {
				newType = 'text';
				addCount++;
			}
		};

	/** 編集フォームを保存できたら、開いていた details を閉じる */
	const closeOnSuccess: SubmitFunction =
		({ formElement }) =>
		async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === 'success') formElement.closest('details')?.removeAttribute('open');
		};

	const typeNames = (ids: string[]) =>
		issueTypes
			.filter((t) => ids.includes(t.id))
			.map((t) => t.name)
			.join('・');
	/** 種別を絞っているのに、選んでいた種別がすべて削除されている（どの課題にも出ない） */
	const noLiveType = (f: CustomFieldDef) =>
		f.issueTypeIds.length > 0 && typeNames(f.issueTypeIds) === '';
</script>

{#snippet issueTypeChecks(selected: string[], idPrefix: string)}
	<fieldset class="types">
		<legend class="label">出す課題種別</legend>
		{#each issueTypes as t (t.id)}
			<label class="check">
				<!-- defaultChecked: 追加できた後のフォームのリセット（form.reset）で、未選択に戻す -->
				<input
					type="checkbox"
					name="issueTypeIds"
					value={t.id}
					id={`${idPrefix}-${t.id}`}
					defaultChecked={selected.includes(t.id)}
				/>
				{t.name}
			</label>
		{/each}
		<p class="hint w-full">何も選ばなければ「すべての課題」に出ます</p>
	</fieldset>
{/snippet}

{#snippet requiredCheck(checked: boolean)}
	<label class="check">
		<input type="checkbox" name="required" defaultChecked={checked} />
		必須（起票と、空にする更新で入力を求めます）
	</label>
{/snippet}

<div class="card">
	<div class="card-head">
		<h2 class="card-title">カスタム属性</h2>
		<p class="card-desc">
			課題に独自の項目を足します。課題の詳細と作成画面に出ます。形式は作った後に変えられません。削除すると、課題に入っている値も表示されなくなります
		</p>
	</div>
	{#if customFields.length > 0}
		<ul class="list" aria-label="カスタム属性の一覧">
			{#each customFields as f, i (f.id)}
				<li class="option-row">
					<SquarePen size={16} class="row-icon shrink-0 text-muted-foreground" />
					{#if writable}
						<details class="edit">
							<summary>
								<span class="truncate">{f.name}</span>
								<Pencil size={14} class="shrink-0 text-muted-foreground" />
								<span class="sr-only">を編集</span>
							</summary>
							<form
								method="POST"
								action="?/updateCustomField"
								use:enhance={closeOnSuccess}
								class="edit-form"
							>
								<input type="hidden" name="id" value={f.id} />
								<p class="text-[0.8125rem] text-muted-foreground">
									形式: {CUSTOM_FIELD_TYPE_LABEL[f.type]}（変更できません）
								</p>
								<div class="field">
									<label class="label" for={`cf-name-${f.id}`}>属性名</label>
									<input
										class="input"
										id={`cf-name-${f.id}`}
										name="name"
										required
										maxlength={50}
										value={f.name}
									/>
								</div>
								<div class="field">
									<label class="label" for={`cf-desc-${f.id}`}>説明</label>
									<input
										class="input"
										id={`cf-desc-${f.id}`}
										name="description"
										maxlength={200}
										value={f.description}
									/>
								</div>
								{@render requiredCheck(f.required)}
								{#if noLiveType(f)}
									<p class="warn text-[0.8125rem]">
										選んでいた種別はすべて削除されています。このまま保存すると、すべての課題に出ます
									</p>
								{/if}
								{@render issueTypeChecks(f.issueTypeIds, `cf-type-${f.id}`)}
								{#if hasItems(f.type)}
									<!-- 保存後はサーバーの選択肢（新しい id）で作り直す。古い行のまま保存すると id が空で送られ、課題の値が外れる -->
									{#key JSON.stringify(f.items)}
										<CustomFieldItemsEditor initial={f.items} label={f.name} />
									{/key}
								{/if}
								<div>
									<button type="submit" class="btn btn-outline">保存</button>
								</div>
							</form>
						</details>
					{:else}
						<span class="min-w-0 flex-1 truncate">{f.name}</span>
					{/if}
					<span class="row-meta min-w-0 shrink truncate text-[0.8125rem] text-muted-foreground">
						{CUSTOM_FIELD_TYPE_LABEL[f.type]}{f.required ? ' · 必須' : ''}{f.issueTypeIds.length > 0
							? ` · ${noLiveType(f) ? '出す種別なし（削除済み）' : typeNames(f.issueTypeIds)}`
							: ''}
					</span>
					{#if writable}
						<form method="POST" action="?/moveCustomField" use:enhance class="row-meta flex">
							<input type="hidden" name="id" value={f.id} />
							<button
								type="submit"
								name="dir"
								value="up"
								class="icon-btn"
								disabled={i === 0}
								aria-label={`${f.name} を上へ`}
								title="上へ"
							>
								<ChevronUp />
							</button>
							<button
								type="submit"
								name="dir"
								value="down"
								class="icon-btn"
								disabled={i === customFields.length - 1}
								aria-label={`${f.name} を下へ`}
								title="下へ"
							>
								<ChevronDown />
							</button>
						</form>
						<ConfirmAction
							action="?/deleteCustomField"
							fields={{ id: f.id }}
							title="カスタム属性の削除"
							description={`カスタム属性「${f.name}」を削除してよろしいですか？\n課題に入っている値も表示されなくなります。`}
							confirmLabel="削除する"
							triggerClass="btn btn-ghost btn-xs"
						>
							{#snippet trigger()}削除{/snippet}
						</ConfirmAction>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
	{#if writable}
		{#if customFields.length >= MAX_CUSTOM_FIELDS}
			<p class="hint">カスタム属性は1つのプロジェクトに{MAX_CUSTOM_FIELDS}個までです</p>
		{:else}
			<form method="POST" action="?/addCustomField" use:enhance={trackAdd} class="grid gap-3">
				<div class="add-head grid items-end gap-3">
					<div class="field">
						<label class="label" for="cf-name">属性名</label>
						<input
							class="input"
							id="cf-name"
							name="name"
							required
							maxlength={50}
							placeholder="例: 発生環境"
						/>
					</div>
					<div class="field">
						<label class="label" for="cf-type">形式</label>
						<select class="input" id="cf-type" name="type" bind:value={newType}>
							{#each CUSTOM_FIELD_TYPES as t (t)}
								<option value={t}>{CUSTOM_FIELD_TYPE_LABEL[t]}</option>
							{/each}
						</select>
					</div>
				</div>
				<div class="field">
					<label class="label" for="cf-desc">説明</label>
					<input class="input" id="cf-desc" name="description" maxlength={200} />
				</div>
				{@render requiredCheck(false)}
				{@render issueTypeChecks([], 'cf-new-type')}
				{#if hasItems(newType)}
					{#key addCount}
						<CustomFieldItemsEditor label="新しい属性" />
					{/key}
				{/if}
				<div>
					<button type="submit" class="btn btn-outline">追加</button>
				</div>
			</form>
		{/if}
	{/if}
</div>

<style>
	/* 親は grid。min-width を 0 にしないと、一覧の行の最小幅（種別名・矢印・削除）で列が広がり、狭い画面で横にはみ出す */
	.card {
		min-width: 0;
	}
	.list {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.add-head {
		grid-template-columns: minmax(0, 1fr) 160px;
	}
	@media (max-width: 480px) {
		.add-head {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	/* 課題種別の行（+page.svelte）と同じ見た目。親の scoped CSS は子に届かないので、ここにも持つ */
	.option-row {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 44px;
		padding: 6px 0;
		border-bottom: 1px solid var(--border);
	}
	.option-row:has(details[open]) {
		align-items: flex-start;
	}
	.option-row:has(details[open]) :global(.row-icon),
	.option-row:has(details[open]) .row-meta {
		margin-top: 10px;
	}
	.warn {
		color: var(--destructive);
	}
	.edit {
		flex: 1;
		min-width: 0;
	}
	.edit summary {
		display: flex;
		align-items: center;
		gap: 6px;
		width: fit-content;
		max-width: 100%;
		cursor: pointer;
		list-style: none;
		border-radius: var(--radius-sm);
	}
	.edit summary::-webkit-details-marker {
		display: none;
	}
	.edit summary:hover {
		text-decoration: underline;
	}
	.edit summary:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.edit[open] summary {
		margin-bottom: 8px;
	}
	.edit-form {
		display: grid;
		gap: 10px;
		padding-bottom: 8px;
	}
	.edit-form p {
		margin: 0;
	}
	.types {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 14px;
		margin: 0;
		padding: 0;
		border: 0;
	}
	.types legend {
		float: left;
		margin-right: 6px;
	}
	.check {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 0.875rem;
	}
</style>
