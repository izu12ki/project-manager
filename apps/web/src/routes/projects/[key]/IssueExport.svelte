<script lang="ts">
	import { X } from '@lucide/svelte';
	import { page } from '$app/state';
	import FormAlert from '#lib/components/FormAlert.svelte';
	import { backlogExportCsv, exportFileName, type ExportProject } from '#lib/backlog-csv-export.ts';
	import {
		collectExport,
		collectIds,
		EXPORT_MAX_ISSUES,
		ExportListChangedError,
		overLimitMessage
	} from '#lib/issue-export.ts';
	import { downloadFile } from '#lib/download.ts';
	import { encodeShiftJis } from '#lib/shift-jis.ts';
	import {
		exportComments,
		exportCustomFields,
		exportIssueIds,
		exportIssues
	} from './issue-export.remote';

	/**
	 * 課題一覧の CSV 出力のダイアログ。開くボタンは絞り込みのフォーム（GET）の中にあるので、ダイアログはフォームの外に置き、
	 * ボタンから open() で開く（フォームの中に置くと、文字コードの選択で絞り込みが送られてしまう）。
	 * 今の URL の絞り込み・並び順の課題を、ID の一覧 → 課題 → コメントの順に少しずつ取り、ブラウザで CSV にする
	 */
	let { project, total }: { project: ExportProject; total: number } = $props();

	const titleId = $props.id();
	let dialog: HTMLDialogElement | undefined = $state();
	// 閉じても残す（開くたびに Shift_JIS に戻さない）
	let encoding = $state<'sjis' | 'utf8'>('sjis');
	let running = $state(false);
	let progress = $state<{ done: number; total: number } | null>(null);
	let message = $state('');
	let notice = $state('');
	let controller: AbortController | null = null;

	const count = (n: number) => n.toLocaleString('ja-JP');

	export function open() {
		message = '';
		notice = '';
		progress = null;
		dialog?.showModal();
	}

	/** 400 と 403（管理者が操作を使えるロールを限った）はサーバーの文言（件数の上限など）を、一覧が変わり続けたときはその旨を出し、それ以外は決まった文を出す */
	const failure = (err: unknown) => {
		if (err instanceof ExportListChangedError) return err.message;
		const { status, body } = (err ?? {}) as { status?: number; body?: { message?: string } };
		return (status === 400 || status === 403) && body?.message
			? body.message
			: 'CSV を出力できませんでした。もう一度お試しください';
	};

	async function run() {
		const key = project.key;
		// 一覧の件数で上限を超えるとわかっていれば、ID を取りに行かない（サーバーも上限を確かめる）
		if (total > EXPORT_MAX_ISSUES) {
			message = overLimitMessage(EXPORT_MAX_ISSUES);
			return;
		}
		const own = new AbortController();
		controller = own;
		running = true;
		message = '';
		notice = '';
		progress = null;
		try {
			const search = page.url.search;
			// 属性の定義は出力の最初に 1 回だけ取る（課題の値は課題と一緒に届く）
			const customFields = await exportCustomFields({ key });
			own.signal.throwIfAborted();
			const ids = await collectIds((offset) => exportIssueIds({ key, search, offset }), {
				signal: own.signal
			});
			own.signal.throwIfAborted();
			progress = { done: 0, total: ids.length };
			const { issues, comments } = await collectExport(
				ids,
				{
					issues: (chunk) => exportIssues({ key, ids: chunk }),
					comments: (chunk, offset) => exportComments({ key, ids: chunk, offset })
				},
				{ signal: own.signal, onProgress: (done, all) => (progress = { done, total: all }) }
			);
			const csv = backlogExportCsv(project, issues, comments, customFields);
			let replaced = 0;
			const filename = exportFileName(key, new Date());
			if (encoding === 'sjis') {
				const encoded = encodeShiftJis(csv);
				replaced = encoded.replaced;
				downloadFile([encoded.bytes as BlobPart], filename, 'text/csv');
			} else {
				// UTF-8 は先頭に BOM を付ける（Excel が UTF-8 と判断できるように）
				downloadFile(['\ufeff', csv], filename, 'text/csv');
			}
			if (replaced > 0)
				notice = `Shift_JIS にない文字 ${count(replaced)} 個を「?」にしました。UTF-8 なら、そのまま出せます`;
			else dialog?.close();
		} catch (err) {
			if (!own.signal.aborted) message = failure(err);
		} finally {
			if (controller === own) controller = null;
			running = false;
		}
	}
</script>

<dialog bind:this={dialog} aria-labelledby={titleId} onclose={() => controller?.abort()}>
	<header>
		<h2 id={titleId}>CSV 出力</h2>
		<button type="button" class="close" aria-label="閉じる" onclick={() => dialog?.close()}>
			<X />
		</button>
	</header>
	<div class="body">
		<p>今の絞り込みと並び順の {count(total)} 件を出力します</p>
		<fieldset>
			<legend class="label">文字コード</legend>
			<label>
				<input type="radio" name="encoding" value="sjis" bind:group={encoding} disabled={running} />
				Shift_JIS（Excel 向け）
			</label>
			<label>
				<input type="radio" name="encoding" value="utf8" bind:group={encoding} disabled={running} />
				UTF-8
			</label>
		</fieldset>
		{#if progress}
			<div class="progress">
				<progress max={Math.max(progress.total, 1)} value={progress.done}></progress>
				<span class="tabular-nums">{count(progress.done)} / {count(progress.total)} 件</span>
			</div>
		{/if}
		{#if notice}<p class="notice" role="status">{notice}</p>{/if}
		{#if message}<FormAlert {message} />{/if}
	</div>
	<div class="actions">
		<button type="button" class="btn btn-outline" onclick={() => dialog?.close()}>
			キャンセル
		</button>
		<button type="button" class="btn btn-primary" disabled={running} onclick={run}>出力</button>
	</div>
</dialog>

<style>
	dialog {
		margin: auto;
		width: calc(100% - 32px);
		max-width: 440px;
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		overflow: hidden;
		background: var(--background);
		color: var(--foreground);
		box-shadow: 0 16px 48px rgb(0 0 0 / 0.2);
	}
	dialog::backdrop {
		background: var(--overlay);
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 8px 8px 8px 16px;
		background: var(--primary);
		color: var(--primary-foreground);
	}
	h2 {
		margin: 0;
		font-size: 0.9375rem;
		font-weight: 600;
	}
	.close {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		border: none;
		border-radius: var(--radius-sm);
		background: transparent;
		color: inherit;
		cursor: pointer;
	}
	.close:hover {
		background: rgb(255 255 255 / 0.15);
	}
	.close :global(svg) {
		width: 20px;
		height: 20px;
	}
	.body {
		display: grid;
		gap: 16px;
		padding: 20px 20px 0;
		font-size: 0.875rem;
	}
	p {
		margin: 0;
		line-height: 1.7;
		overflow-wrap: anywhere;
	}
	fieldset {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 16px;
		margin: 0;
		padding: 0;
		border: none;
	}
	fieldset label {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}
	legend {
		float: left;
		margin-right: 4px;
	}
	.progress {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	progress {
		flex: 1;
		min-width: 0;
		accent-color: var(--primary);
	}
	.notice {
		color: var(--muted-foreground);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 12px;
		padding: 20px;
	}
	.actions .btn {
		min-width: 104px;
	}
</style>
