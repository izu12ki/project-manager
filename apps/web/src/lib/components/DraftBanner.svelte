<script lang="ts">
	import { History } from '@lucide/svelte';
	import { formatDateTime } from '#lib/labels.ts';

	let {
		savedAt,
		stale = false,
		onrestore,
		ondiscard
	}: {
		/** バックアップした時刻（ms） */
		savedAt: number;
		/** バックアップの後に、ほかの人がタイトル・本文を変えた */
		stale?: boolean;
		onrestore: () => void;
		ondiscard: () => void;
	} = $props();
</script>

<!-- 保存・送信していない入力のバックアップ（$lib/drafts.ts）があることを知らせる。操作をふさがないよう、モーダルにはしない -->
<div role="status" class="alert draft-banner">
	<History />
	<div class="grid gap-2">
		<p class="m-0">保存されていない入力があります（{formatDateTime(new Date(savedAt))}）</p>
		{#if stale}
			<p class="m-0 text-[0.8125rem] text-muted-foreground">
				この後に、ほかの人がタイトル・本文を変えています
			</p>
		{/if}
		<div class="flex flex-wrap gap-2">
			<button type="button" class="btn btn-primary btn-sm" onclick={onrestore}>復元する</button>
			<button type="button" class="btn btn-outline btn-sm" onclick={ondiscard}>破棄する</button>
		</div>
	</div>
</div>

<style>
	.draft-banner {
		border-color: var(--c-amber, var(--border));
	}
</style>
