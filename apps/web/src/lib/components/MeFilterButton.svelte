<script lang="ts">
	import { UserRound } from '@lucide/svelte';

	/**
	 * 担当者・登録者の絞り込みの横に置く「自分」のボタン。押すと自分で絞り、もう一度押すと外す。
	 * 文言は既定が担当者用で、登録者などでは label・offLabel を渡す
	 */
	let {
		pressed,
		label = '自分が担当の課題だけ表示',
		offLabel = '自分が担当の課題の絞り込みを外す',
		onclick
	}: {
		pressed: boolean;
		label?: string;
		/** 押した状態の title */
		offLabel?: string;
		onclick: (e: MouseEvent & { currentTarget: HTMLButtonElement }) => void;
	} = $props();
</script>

<button
	type="button"
	class="icon-btn icon-btn-bordered me"
	aria-pressed={pressed}
	aria-label={label}
	title={pressed ? offLabel : label}
	{onclick}
>
	<UserRound />
</button>

<style>
	.me {
		border-radius: var(--radius-pill);
	}
	.me[aria-pressed='true'] {
		border-color: var(--primary);
		background: var(--primary-soft);
		color: var(--primary-ink);
	}
</style>
