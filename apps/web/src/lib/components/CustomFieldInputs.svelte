<script lang="ts">
	import { SquarePen } from '@lucide/svelte';
	import MultiSelect from '#lib/components/MultiSelect.svelte';
	import {
		appliesTo,
		hasItems,
		type CustomFieldDef,
		type CustomValue,
		type CustomValues
	} from '#lib/custom-fields.ts';

	// 課題の詳細と起票で共通のカスタム属性の欄。属性表（prop-list）の行として並べる。
	// 欄の name は単一が `cf:<id>`、複数（複数リスト・チェックボックス）が `cfm:<id>`
	interface Props {
		defs: CustomFieldDef[];
		/** 選んでいる種別。この種別に出す属性だけを出す */
		typeId: string | null;
		/** 今の値（visibleCustomValues の結果）。起票では {} */
		values: CustomValues;
		disabled: boolean;
		/** 属性フォーム（form 属性）。フォームの中に置くときは不要（複数リストの欄は form 属性を持てない） */
		form?: string;
	}
	let { defs, typeId, values, disabled, form }: Props = $props();

	const shownDefs = $derived(defs.filter((d) => appliesTo(d, typeId)));
	const idsOf = (v: CustomValue | undefined): string[] =>
		v === undefined ? [] : Array.isArray(v) ? v : [String(v)];
	const textOf = (v: CustomValue | undefined): string => (v === undefined ? '' : String(v));
</script>

{#each shownDefs as def (def.id)}
	{@const id = `custom-field-${def.id}`}
	{@const value = values[def.id]}
	{@const mark = def.required ? ' *' : ''}
	<div class="prop-row">
		{#if def.type === 'radio' || def.type === 'checkbox' || def.type === 'multiSelect'}
			<span class="prop-label" id={`${id}-label`}>
				<SquarePen style="--c: var(--c-gray)" />{def.name}{mark}
			</span>
		{:else}
			<label for={id}><SquarePen style="--c: var(--c-gray)" />{def.name}{mark}</label>
		{/if}
		<div class="min-w-0">
			{#if def.type === 'text'}
				<input
					class="input"
					{id}
					name={`cf:${def.id}`}
					value={textOf(value)}
					maxlength={255}
					aria-required={def.required || undefined}
					aria-describedby={def.description ? `${id}-hint` : undefined}
					{disabled}
					{form}
				/>
			{:else if def.type === 'textarea'}
				<textarea
					class="input"
					{id}
					name={`cf:${def.id}`}
					value={textOf(value)}
					rows={3}
					maxlength={10000}
					aria-required={def.required || undefined}
					aria-describedby={def.description ? `${id}-hint` : undefined}
					{disabled}
					{form}></textarea>
			{:else if def.type === 'number'}
				<input
					class="input"
					{id}
					type="number"
					step="any"
					inputmode="decimal"
					name={`cf:${def.id}`}
					value={textOf(value)}
					aria-required={def.required || undefined}
					aria-describedby={def.description ? `${id}-hint` : undefined}
					{disabled}
					{form}
				/>
			{:else if def.type === 'date'}
				<input
					class="input"
					{id}
					type="date"
					name={`cf:${def.id}`}
					value={textOf(value)}
					aria-required={def.required || undefined}
					aria-describedby={def.description ? `${id}-hint` : undefined}
					{disabled}
					{form}
				/>
			{:else if def.type === 'select'}
				<select
					class="select"
					{id}
					name={`cf:${def.id}`}
					value={textOf(value)}
					aria-required={def.required || undefined}
					aria-describedby={def.description ? `${id}-hint` : undefined}
					{disabled}
					{form}
				>
					<option value="">未設定</option>
					{#each def.items as it (it.id)}
						<option value={it.id}>{it.name}</option>
					{/each}
				</select>
			{:else if def.type === 'radio'}
				<div
					class="choices"
					role="radiogroup"
					aria-labelledby={`${id}-label`}
					aria-required={def.required || undefined}
					aria-describedby={def.description ? `${id}-hint` : undefined}
				>
					<label class="choice">
						<input
							type="radio"
							name={`cf:${def.id}`}
							value=""
							checked={value === undefined}
							{disabled}
							{form}
						/>
						未設定
					</label>
					{#each def.items as it (it.id)}
						<label class="choice">
							<input
								type="radio"
								name={`cf:${def.id}`}
								value={it.id}
								checked={textOf(value) === it.id}
								{disabled}
								{form}
							/>
							{it.name}
						</label>
					{/each}
				</div>
			{:else if def.type === 'checkbox'}
				<!-- 全部外したときも送るための空の値（サービス側で除く） -->
				{#if !disabled}<input type="hidden" name={`cfm:${def.id}`} value="" {form} />{/if}
				<div
					class="choices"
					role="group"
					aria-labelledby={`${id}-label`}
					aria-describedby={def.description ? `${id}-hint` : undefined}
				>
					{#each def.items as it (it.id)}
						<label class="choice">
							<input
								type="checkbox"
								name={`cfm:${def.id}`}
								value={it.id}
								checked={idsOf(value).includes(it.id)}
								{disabled}
								{form}
							/>
							{it.name}
						</label>
					{/each}
				</div>
			{:else if hasItems(def.type)}
				<!-- 複数リスト。全部外したときも送るための空の値 -->
				{#if !disabled}<input type="hidden" name={`cfm:${def.id}`} value="" />{/if}
				<MultiSelect
					{id}
					name={`cfm:${def.id}`}
					options={def.items.map((it) => ({ value: it.id, label: it.name }))}
					selected={idsOf(value)}
					placeholder="未設定"
					{disabled}
					aria-describedby={def.description ? `${id}-hint` : undefined}
				/>
			{/if}
			{#if def.description}<p class="hint" id={`${id}-hint`}>{def.description}</p>{/if}
		</div>
	</div>
{/each}

<style>
	.choices {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 14px;
	}
	.choice {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 0.875rem;
	}
</style>
