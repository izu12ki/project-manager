<script lang="ts">
	import { Download } from '@lucide/svelte';
	import { page } from '$app/state';
	import { formatBytes } from '#lib/attachment-rules.ts';
	import { downloadUrl } from '#lib/download.ts';
	import { toast } from '#lib/toast.svelte.ts';
	import { getAttachment } from './attachment.remote';

	// このページは、添付のリンクを直接開いたとき（新しいタブ・Slack に貼ったリンクなど）に見せる画面。
	// 直接開くと Cloudflare が静的な枠（index.html）を返すので、この画面がファイルを見せる。
	// `fetch`・`<img>` は `Accept` が `text/html` ではないので、同じ URL の `+server.ts` に届き、中身が返る。
	// `@` でレイアウトをルートに戻しているのは、プロジェクトのレイアウトを通さないため
	// （キーを変えた後の古いキーの URL でも、ID だけで開けるように）。開いただけでは何も保存しない
	const attachment = $derived(await getAttachment({ id: page.params.id! }));

	let downloading = $state(false);
	async function download() {
		downloading = true;
		try {
			await downloadUrl(attachment.url, attachment.filename);
		} catch {
			toast.error('ダウンロードできませんでした');
		} finally {
			downloading = false;
		}
	}
</script>

<svelte:head><title>{attachment.filename} | Tact</title></svelte:head>

<section class="card grid w-full max-w-[800px] gap-4">
	<h1 class="m-0 text-xl font-bold break-all">{attachment.filename}</h1>
	{#if attachment.isImage}
		<img src={attachment.url} alt={attachment.filename} class="max-w-full" />
	{/if}
	<p class="m-0 text-sm text-muted-foreground">{formatBytes(attachment.size)}</p>
	<div class="flex flex-wrap items-center gap-3">
		<button type="button" class="btn btn-primary" disabled={downloading} onclick={download}>
			<Download class="size-4" /> ダウンロード
		</button>
		{#if attachment.issue}
			<a href={`/projects/${attachment.issue.key}/issues/${attachment.issue.number}`}>
				{attachment.issue.key}-{attachment.issue.number} の課題へ
			</a>
		{/if}
	</div>
</section>
