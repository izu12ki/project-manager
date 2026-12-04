<script lang="ts">
	import { enhance } from '#lib/forms.ts';
	import FormAlert from '#lib/components/FormAlert.svelte';
	import type { HeavyOp, MinRole } from '#lib/heavy-ops.ts';
	import { toast } from '#lib/toast.svelte.ts';

	let { data, form } = $props();

	const ALL: [MinRole, string][] = [
		['admin', '管理者のみ'],
		['member', '管理者とメンバー'],
		['guest', '管理者・メンバー・ゲスト']
	];
	// CSV 出力はゲストに広げない（顧客に課題とコメントをまとめて持ち出させない）
	const OPS: { op: HeavyOp; label: string; desc: string; choices: [MinRole, string][] }[] = [
		{
			op: 'api',
			label: 'API キー',
			desc: 'キーの発行と、発行済みのキーでの呼び出し。スクリプトから繰り返し呼ぶと、多くの読み書きが発生します',
			choices: ALL
		},
		{
			op: 'export',
			label: '課題一覧の CSV 出力',
			desc: '課題 3,000 件・コメント 1 万件で約 10 万行の読み取りが発生します',
			choices: ALL.slice(0, 2)
		},
		{
			op: 'bulkEdit',
			label: '課題一覧のまとめて操作',
			desc: '500 件をまとめて変えると、数千行の書き込みが発生します',
			choices: ALL
		}
	];

	$effect(() => {
		if (form?.saved) toast.success('保存しました');
	});
</script>

<section class="grid w-full max-w-[960px] gap-6">
	<div class="grid gap-1">
		<h1 class="page-title">設定</h1>
		<p class="page-desc">ワークスペース全体の設定です</p>
	</div>

	{#if form?.message}<FormAlert message={form.message} />{/if}

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">重い操作を使えるロール</h2>
			<p class="card-desc">
				Workers の無料プランでは、1
				日にデータベース（DB）に読み書きできる行数に上限があります。以下の設定で、DB
				に多くの読み書きが発生する操作を許可する権限を絞れます。
			</p>
			<p class="card-desc">※閲覧者は閲覧専用の権限のため設定できません。</p>
		</div>
		<!-- 保存の後にフォームを初期の選択肢に戻さない（select の value は属性ではないので、戻すと最初の選択肢になり、
		     次の保存でその値を書いてしまう） -->
		<form
			method="POST"
			use:enhance={() =>
				async ({ update }) =>
					update({ reset: false })}
			class="grid gap-5"
		>
			{#each OPS as { op, label, desc, choices } (op)}
				<div class="field">
					<label class="label" for="heavy-{op}">{label}</label>
					<select class="select w-64" id="heavy-{op}" name={op} value={data.policy[op]}>
						{#each choices as [value, text] (value)}
							<option {value}>{text}</option>
						{/each}
					</select>
					<p class="hint">{desc}</p>
				</div>
			{/each}
			<div>
				<button type="submit" class="btn btn-primary">保存</button>
			</div>
		</form>
	</div>
</section>
