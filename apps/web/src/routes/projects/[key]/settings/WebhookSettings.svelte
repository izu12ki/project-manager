<script lang="ts">
	import type { SubmitFunction } from '$app/forms';
	import { enhance } from '#lib/forms.ts';
	import { formatDateTime } from '#lib/labels.ts';
	import { Check, Copy, LoaderCircle, Pencil, Send, Webhook } from '@lucide/svelte';
	import ConfirmAction from '#lib/components/ConfirmAction.svelte';

	type Hook = {
		id: string;
		name: string;
		url: string;
		events: string[];
		secret: string;
		lastError: string | null;
		lastErrorAt: Date | null;
	};
	type TestResult = { ok: true; status: number } | { ok: false; error: string };

	let {
		webhooks,
		writable,
		test = null
	}: {
		webhooks: Hook[];
		writable: boolean;
		/** 直前のテスト送信の結果（form action の戻り値） */
		test?: { id: string; result: TestResult } | null;
	} = $props();

	/** services/webhooks.ts の WEBHOOK_LIMIT と同じ */
	const LIMIT = 5;
	const EVENTS = [
		['created', '起票'],
		['updated', '更新'],
		['commented', 'コメント'],
		['deleted', '削除']
	] as const;

	const eventsLabel = (events: string[]) =>
		events.length === EVENTS.length
			? 'すべて'
			: EVENTS.filter(([v]) => events.includes(v))
					.map(([, l]) => l)
					.join('・');

	/** テスト送信の応答待ち（最大 10 秒）の webhook */
	let testing = $state<string | null>(null);
	const trackTest: SubmitFunction = ({ formData }) => {
		testing = String(formData.get('id'));
		return async ({ update }) => {
			try {
				await update({ reset: false });
			} finally {
				testing = null;
			}
		};
	};

	/** 編集フォームを保存できたら、開いていた details を閉じる */
	const closeOnSuccess: SubmitFunction =
		({ formElement }) =>
		async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === 'success') formElement.closest('details')?.removeAttribute('open');
		};

	let copied = $state<string | null>(null);
	let timer: ReturnType<typeof setTimeout>;
	async function copySecret(h: Hook) {
		try {
			await navigator.clipboard.writeText(h.secret);
			copied = h.id;
			clearTimeout(timer);
			timer = setTimeout(() => (copied = null), 2000);
		} catch {
			// クリップボードが使えない環境では手動コピーに任せる
		}
	}
</script>

{#snippet eventChecks(events: readonly string[])}
	<fieldset class="events">
		<legend class="label">送る出来事</legend>
		{#each EVENTS as [value, label] (value)}
			<!-- defaultChecked: 追加できた後のフォームのリセット（form.reset）で、既定の選択に戻す -->
			<label class="check">
				<input type="checkbox" name="events" {value} defaultChecked={events.includes(value)} />
				{label}
			</label>
		{/each}
	</fieldset>
{/snippet}

<div class="card">
	<div class="card-head">
		<h2 class="card-title">Webhook</h2>
		<p class="card-desc">
			課題の起票・更新・コメント・削除を、指定した URL に JSON
			で送ります。送る内容と署名の確かめ方は、ドキュメントの「Webhook」を見てください
		</p>
	</div>
	{#if webhooks.length > 0}
		<ul class="list" aria-label="Webhook の一覧">
			{#each webhooks as h (h.id)}
				<li class="hook">
					<div class="hook-head">
						<Webhook size={16} class="mt-0.5 shrink-0 text-muted-foreground" />
						{#if writable}
							<details class="edit">
								<summary>
									<span class="truncate font-medium">{h.name}</span>
									<Pencil size={14} class="shrink-0 text-muted-foreground" />
									<span class="sr-only">を編集</span>
								</summary>
								<form
									method="POST"
									action="?/updateWebhook"
									use:enhance={closeOnSuccess}
									class="edit-form"
								>
									<input type="hidden" name="id" value={h.id} />
									<input
										class="input"
										name="name"
										aria-label={`${h.name} の名前`}
										required
										maxlength={50}
										value={h.name}
									/>
									<input
										class="input mono"
										name="url"
										type="url"
										aria-label={`${h.name} の URL`}
										required
										maxlength={2000}
										value={h.url}
									/>
									{@render eventChecks(h.events)}
									<div>
										<button type="submit" class="btn btn-outline">保存</button>
									</div>
								</form>
							</details>
						{:else}
							<span class="min-w-0 flex-1 truncate font-medium">{h.name}</span>
						{/if}
						{#if writable}
							<div class="actions">
								<form method="POST" action="?/testWebhook" use:enhance={trackTest}>
									<input type="hidden" name="id" value={h.id} />
									<button type="submit" class="btn btn-ghost btn-xs" disabled={testing === h.id}>
										{#if testing === h.id}<LoaderCircle class="animate-spin" />送信中…{:else}<Send
											/>テスト送信{/if}
									</button>
								</form>
								<ConfirmAction
									action="?/deleteWebhook"
									fields={{ id: h.id }}
									title="Webhook の削除"
									description={`Webhook「${h.name}」を削除してよろしいですか？\nこの URL には送らなくなります。`}
									confirmLabel="削除する"
									triggerClass="btn btn-ghost btn-xs"
								>
									{#snippet trigger()}削除{/snippet}
								</ConfirmAction>
							</div>
						{/if}
					</div>
					<div class="hook-body">
						<p class="mono truncate text-[0.8125rem]">{h.url}</p>
						<p class="text-[0.8125rem] text-muted-foreground">
							送る出来事: {eventsLabel(h.events)}
						</p>
						{#if test?.id === h.id}
							<p
								role="status"
								class="text-[0.8125rem]"
								style:color={test.result.ok ? 'var(--c-green)' : 'var(--c-red)'}
							>
								{test.result.ok
									? `テスト送信: 成功（HTTP ${test.result.status}）`
									: `テスト送信: 失敗: ${test.result.error}`}
							</p>
						{:else if h.lastError}
							<p class="text-[0.8125rem]" style:color="var(--c-red)">
								最後の失敗: {h.lastError}{h.lastErrorAt
									? `（${formatDateTime(h.lastErrorAt)}）`
									: ''}
							</p>
						{/if}
						<details class="secret">
							<summary class="text-[0.8125rem]">シークレット</summary>
							<div class="flex gap-2">
								<input
									class="input mono"
									readonly
									aria-label={`${h.name} のシークレット`}
									value={h.secret}
									onfocus={(e) => e.currentTarget.select()}
								/>
								<button type="button" class="btn btn-outline" onclick={() => copySecret(h)}>
									{#if copied === h.id}<Check size={16} />コピーしました{:else}<Copy
											size={16}
										/>コピー{/if}
								</button>
								{#if writable}
									<ConfirmAction
										action="?/regenerateWebhookSecret"
										fields={{ id: h.id }}
										title="シークレットの作り直し"
										description="作り直すと、今のシークレットでは署名を確かめられなくなります。受け口の設定も新しいシークレットに変えてください。"
										confirmLabel="作り直す"
										triggerClass="btn btn-ghost"
									>
										{#snippet trigger()}作り直す{/snippet}
									</ConfirmAction>
								{/if}
							</div>
							<p class="hint">
								受け口では、本文をこのシークレットで HMAC-SHA256 した値と X-PM-Signature-256
								ヘッダを比べて、このツールから届いたことを確かめられます。
							</p>
						</details>
					</div>
				</li>
			{/each}
		</ul>
	{/if}
	{#if writable}
		{#if webhooks.length >= LIMIT}
			<p class="hint">Webhook は {LIMIT} 本までです。</p>
		{:else}
			<form method="POST" action="?/addWebhook" use:enhance class="grid gap-3">
				<div class="grid items-end gap-3" style="grid-template-columns: 200px minmax(0, 1fr)">
					<div class="field">
						<label class="label" for="webhook-name">名前</label>
						<input
							class="input"
							id="webhook-name"
							name="name"
							required
							maxlength={50}
							placeholder="例: 社内の通知"
						/>
					</div>
					<div class="field">
						<label class="label" for="webhook-url">URL</label>
						<input
							class="input mono"
							id="webhook-url"
							name="url"
							type="url"
							required
							maxlength={2000}
							placeholder="https://"
						/>
					</div>
				</div>
				<div class="flex flex-wrap items-end justify-between gap-3">
					{@render eventChecks(EVENTS.map(([v]) => v))}
					<button type="submit" class="btn btn-outline">追加</button>
				</div>
			</form>
		{/if}
	{/if}
</div>

<style>
	.list {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.hook {
		display: grid;
		gap: 4px;
		padding: 10px 0;
		border-bottom: 1px solid var(--border);
	}
	.hook-head {
		display: flex;
		align-items: flex-start;
		gap: 10px;
	}
	.hook-body {
		display: grid;
		gap: 2px;
		min-width: 0;
		padding-left: 26px;
	}
	.hook-body p {
		margin: 0;
	}
	.actions {
		display: flex;
		align-items: center;
		gap: 4px;
		margin-left: auto;
	}
	.edit {
		flex: 1;
		min-width: 0;
	}
	.edit summary,
	.secret summary {
		display: flex;
		align-items: center;
		gap: 6px;
		width: fit-content;
		max-width: 100%;
		cursor: pointer;
		list-style: none;
		border-radius: var(--radius-sm);
	}
	.edit summary::-webkit-details-marker,
	.secret summary::-webkit-details-marker {
		display: none;
	}
	.edit summary:hover,
	.secret summary:hover {
		text-decoration: underline;
	}
	.edit summary:focus-visible,
	.secret summary:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.edit[open] summary {
		margin-bottom: 8px;
	}
	.secret summary {
		color: var(--muted-foreground);
	}
	.secret[open] summary {
		margin-bottom: 6px;
	}
	.edit-form {
		display: grid;
		gap: 8px;
		padding-bottom: 8px;
	}
	.events {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 14px;
		margin: 0;
		padding: 0;
		border: 0;
	}
	.events legend {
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
