<script lang="ts">
	import type { SubmitFunction } from '$app/forms';
	import { enhance } from '#lib/forms.ts';
	import {
		PROJECT_KEY_INPUT_PATTERN,
		PROJECT_KEY_MAX,
		PROJECT_KEY_RULE
	} from '#lib/project-key.ts';
	import {
		Archive,
		ArchiveRestore,
		ChevronDown,
		ChevronUp,
		CircleCheck,
		Flag,
		LoaderCircle,
		Mail,
		Pencil,
		RotateCcw,
		Tag
	} from '@lucide/svelte';
	import { PROJECT_STATUS_MAX, STATUS_MAX_MESSAGE } from '#lib/board-limits.ts';
	import ColorPicker from '#lib/components/ColorPicker.svelte';
	import ConfirmAction from '#lib/components/ConfirmAction.svelte';
	import FormAlert from '#lib/components/FormAlert.svelte';
	import InviteLinkBox from '#lib/components/InviteLinkBox.svelte';
	import ProjectIcon from '#lib/components/ProjectIcon.svelte';
	import RolePill from '#lib/components/RolePill.svelte';
	import { FIXED_STATUSES, ROLE_LABEL, colorFor, colorVar } from '#lib/labels.ts';
	import { leaversOfTeam, memberSources } from '#lib/teams.ts';
	import { toast } from '#lib/toast.svelte.ts';
	import type { PageProps } from './$types';
	import BacklogIssueImport from './BacklogIssueImport.svelte';
	import CustomFieldSettings from './CustomFieldSettings.svelte';
	import WebhookSettings from './WebhookSettings.svelte';

	let { data, form }: PageProps = $props();

	/** 参加者ごとの出どころ（個人で追加したか・どのチーム経由か） */
	const sources = $derived(memberSources(data.members, data.memberTeams, data.projectTeams));

	function sourceLabel(s: { direct: boolean; teamNames: string[] } | undefined) {
		if (!s) return '';
		if (s.teamNames.length === 0) return s.direct ? '個人' : '';
		const teams = s.teamNames.join('、');
		return s.direct ? `個人・チーム: ${teams}` : `チーム: ${teams}`;
	}

	// 招待はメールの送信を待ってから応答するので、送信中はボタンで作成中と知らせ、前の招待リンクは隠す
	let inviting = $state(false);
	const trackInvite: SubmitFunction = () => {
		inviting = true;
		return async ({ update }) => {
			try {
				await update();
			} finally {
				inviting = false;
			}
		};
	};
	const writable = $derived(!data.project.archivedAt);
	// アイコン・色・キーの変更をその場でプレビューする
	let icon = $derived(data.project.icon ?? '');
	let color = $derived(data.project.color ?? '');
	let key = $derived(data.project.key);
	/** 選んだアイコン画像のプレビュー（object URL） */
	let iconPreview = $state<string | null>(null);

	function pickIcon(e: Event) {
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		if (iconPreview) URL.revokeObjectURL(iconPreview);
		iconPreview = file ? URL.createObjectURL(file) : null;
	}

	$effect(() => {
		if (form?.saved) toast.success('保存しました');
	});

	/** 編集フォームを保存できたら、開いていた details を閉じる */
	const closeOnSuccess: SubmitFunction =
		({ formElement }) =>
		async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === 'success') formElement.closest('details')?.removeAttribute('open');
		};
</script>

<section class="grid w-full max-w-[800px] gap-6">
	{#if form?.message}<FormAlert message={form.message} />{/if}

	<form
		method="POST"
		action="?/update"
		class="card"
		use:enhance={() =>
			async ({ update }) =>
				update({ reset: false })}
	>
		<div class="card-head">
			<h2 class="card-title">基本情報</h2>
			<p class="card-desc">プロジェクト名・キー・アイコン・色・説明を変更します</p>
		</div>
		<div class="flex flex-wrap items-end gap-4">
			<ProjectIcon
				project={{
					key: key || '?',
					icon: icon || null,
					color: color || null,
					iconImageId: data.project.iconImageId
				}}
				size={40}
			/>
			<div class="field">
				<label class="label" for="project-icon">アイコン</label>
				<input
					class="input"
					style="width: 120px"
					id="project-icon"
					name="icon"
					maxlength={16}
					placeholder={key[0] ?? ''}
					aria-describedby="project-icon-hint"
					bind:value={icon}
				/>
			</div>
			<p class="hint pb-2" id="project-icon-hint">
				絵文字や2文字までの文字。空欄ならキーの頭文字。アイコン画像を設定しているときは画像を出します
			</p>
		</div>
		<div class="field">
			<span class="label">色</span>
			<ColorPicker
				name="color"
				value={data.project.color ?? ''}
				allowAuto
				label="色"
				onchange={(v) => (color = v)}
			/>
		</div>
		<div class="field">
			<label class="label" for="project-key">キー</label>
			<input
				class="input mono"
				style="width: 200px"
				id="project-key"
				name="key"
				required
				maxlength={PROJECT_KEY_MAX}
				pattern={PROJECT_KEY_INPUT_PATTERN}
				aria-describedby="project-key-hint"
				bind:value={key}
			/>
			<p class="hint" id="project-key-hint">
				{PROJECT_KEY_RULE}。変更すると URL と課題キー（{key.toUpperCase() || data.project.key}-1
				など）も変わります
			</p>
		</div>
		<div class="field">
			<label class="label" for="project-name">プロジェクト名</label>
			<input
				class="input"
				id="project-name"
				name="name"
				required
				maxlength={100}
				value={data.project.name}
			/>
		</div>
		<div class="field">
			<label class="label" for="project-description">説明</label>
			<textarea
				class="textarea"
				id="project-description"
				name="description"
				rows="3"
				value={data.project.description}></textarea>
		</div>
		<div><button type="submit" class="btn btn-primary">保存</button></div>
	</form>

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">アイコン画像</h2>
			<p class="card-desc">
				PNG・JPEG・GIF・WebP（1MB
				以下）。設定すると、文字のアイコンの代わりにサイドバーやプロジェクト一覧に出します。正方形の画像がきれいに表示されます
			</p>
		</div>
		<div class="flex flex-wrap items-end gap-4">
			<ProjectIcon project={data.project} src={iconPreview} size={64} />
			<form
				method="POST"
				action="?/setIconImage"
				enctype="multipart/form-data"
				class="flex flex-wrap items-end gap-2"
				use:enhance={() =>
					async ({ result, update }) => {
						await update();
						if (result.type === 'success') {
							if (iconPreview) URL.revokeObjectURL(iconPreview);
							iconPreview = null;
						}
					}}
			>
				<div class="field">
					<label class="label" for="project-icon-image">画像</label>
					<input
						class="input"
						id="project-icon-image"
						name="image"
						type="file"
						accept="image/png,image/jpeg,image/gif,image/webp"
						required
						onchange={pickIcon}
					/>
				</div>
				<button type="submit" class="btn btn-primary">設定</button>
			</form>
			{#if data.project.iconImageId}
				<form method="POST" action="?/removeIconImage" use:enhance>
					<button type="submit" class="btn btn-outline">画像を外す</button>
				</form>
			{/if}
		</div>
	</div>

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">参加者</h2>
			<p class="card-desc">
				{data.members.length} 名が参加しています。管理者は全プロジェクトに参加しています。
			</p>
		</div>
		<div class="grid gap-2">
			<h3 class="section-title">チーム</h3>
			{#if data.projectTeams.length === 0}
				<p class="hint">
					入っているチームはありません。チームを追加すると、そのメンバーがまとめて参加します
				</p>
			{:else}
				<ul class="list">
					{#each data.projectTeams as t (t.id)}
						{@const leavers = leaversOfTeam(t.id, data.members, data.memberTeams)}
						<li class="team">
							<span class="min-w-0 flex-1 truncate font-medium">{t.name}</span>
							<span class="text-[0.8125rem] text-muted-foreground tabular-nums">
								{t.memberCount} 名
							</span>
							{#if leavers.length > 0}
								<ConfirmAction
									action="?/removeTeam"
									fields={{ id: t.id }}
									title="チームを外す"
									description={`次の人がこのプロジェクトから外れます: ${leavers.join('、')}\n担当している課題は未割当になります。`}
									confirmLabel="外す"
								>
									{#snippet trigger()}外す{/snippet}
								</ConfirmAction>
							{:else}
								<!-- 外れる人がいない（個人でも追加されている・別のチームでも入っている）ので確認しない -->
								<form method="POST" action="?/removeTeam" use:enhance style="display: contents">
									<input type="hidden" name="id" value={t.id} />
									<button type="submit" class="btn btn-outline btn-sm">外す</button>
								</form>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			{#if data.teamCandidates.length > 0}
				<form
					method="POST"
					action="?/addTeam"
					use:enhance
					class="grid items-end gap-3"
					style="grid-template-columns: minmax(0, 1fr) auto"
				>
					<div class="field">
						<label class="label" for="add-team">追加するチーム</label>
						<select class="select" id="add-team" name="id">
							{#each data.teamCandidates as t (t.id)}
								<option value={t.id}>{t.name}</option>
							{/each}
						</select>
					</div>
					<button type="submit" class="btn btn-outline">追加</button>
				</form>
			{:else if !data.hasTeams}
				<p class="hint">
					チームは<a href="/admin/teams" class="underline">管理の「チーム」</a>で作成します
				</p>
			{/if}
		</div>

		<div class="grid gap-2">
			<h3 class="section-title">ユーザー</h3>
			<ul class="list">
				{#each data.members as m (m.id)}
					{@const source = sources.get(m.id)}
					{@const teamNames = source?.teamNames.join('、') ?? ''}
					<li class="member">
						<span class="avatar" style:--c={colorFor(m.name)}>{m.name[0]}</span>
						<div class="grid min-w-0" style="line-height: 1.3">
							<span class="font-medium">{m.name}</span>
							<span class="truncate text-[0.8125rem] text-muted-foreground">{m.email}</span>
						</div>
						<span class="source text-[0.8125rem] text-muted-foreground">{sourceLabel(source)}</span>
						<RolePill role={m.role} />
						{#if source && !source.direct && source.teamNames.length > 0}
							<button
								type="button"
								class="btn btn-outline btn-sm"
								disabled
								title={`${teamNames} から参加しています。チームから外すか、このプロジェクトからチームを外してください`}
							>
								外す
							</button>
						{:else if source && source.teamNames.length > 0}
							<ConfirmAction
								action="?/removeMember"
								fields={{ id: m.id }}
								title="個人としての追加を外す"
								description={`${m.name} さんの個人としての追加を外します。${teamNames} 経由で参加を続けます。`}
								confirmLabel="外す"
							>
								{#snippet trigger()}外す{/snippet}
							</ConfirmAction>
						{:else}
							<ConfirmAction
								action="?/removeMember"
								fields={{ id: m.id }}
								title="参加者の削除"
								description={`${m.name} さんをこのプロジェクトから外してよろしいですか？\n担当している課題は未割当になります。`}
								confirmLabel="外す"
							>
								{#snippet trigger()}外す{/snippet}
							</ConfirmAction>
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
								<option value={u.id}>
									{u.name}（{ROLE_LABEL[u.role]}{u.viaTeam ? '・チーム経由で参加中' : ''}）
								</option>
							{/each}
						</select>
					</div>
					<button type="submit" class="btn btn-outline">追加</button>
				</form>
			{/if}
		</div>
	</div>

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">ゲスト・閲覧者</h2>
			<p class="card-desc">
				ゲストはこのプロジェクトの課題の閲覧・作成・編集とコメントができます（課題の削除はできません）。閲覧者は閲覧だけで、起票・編集・コメント・添付はできません
			</p>
		</div>
		<form
			method="POST"
			action="?/inviteGuest"
			use:enhance={trackInvite}
			class="grid items-end gap-3"
			style="grid-template-columns: minmax(0, 1fr) auto auto"
		>
			<div class="field">
				<label class="label" for="guest-email">メールアドレス</label>
				<input class="input" id="guest-email" name="email" type="email" required />
			</div>
			<div class="field">
				<label class="label" for="guest-role">ロール</label>
				<select class="select" id="guest-role" name="role">
					<option value="viewer">{ROLE_LABEL.viewer}</option>
					<option value="guest" selected>{ROLE_LABEL.guest}</option>
				</select>
			</div>
			<button type="submit" class="btn btn-outline" disabled={inviting} aria-busy={inviting}>
				{#if inviting}
					<LoaderCircle size={16} class="motion-safe:animate-spin" />招待リンクを作成中…
				{:else}
					招待する
				{/if}
			</button>
		</form>
		{#if form?.inviteUrl && !inviting}
			<InviteLinkBox url={form.inviteUrl} mailError={form.mailError} />
		{/if}
		{#if data.invitations.length > 0}
			<div class="grid">
				<div class="pb-1 text-[0.8125rem] font-medium text-muted-foreground">招待中</div>
				{#each data.invitations as inv (inv.id)}
					{@const teamNames = inv.teams
						.filter((t) => data.projectTeams.some((pt) => pt.id === t.id))
						.map((t) => t.name)}
					<div class="invite">
						<Mail size={16} class="shrink-0 text-muted-foreground" />
						<span class="min-w-40 flex-1 truncate">{inv.email}</span>
						{#if teamNames.length > 0}<span class="text-[0.8125rem] text-muted-foreground">
								チーム: {teamNames.join('、')}
							</span>{/if}
						{#if inv.expired}<span class="pill pill-urgent">期限切れ</span>{/if}
						<form method="POST" action="?/reissue" use:enhance>
							<input type="hidden" name="id" value={inv.id} />
							<button
								type="submit"
								class="btn btn-ghost btn-xs"
								title="コピーすると招待を再発行し、以前のリンクは無効になります"
							>
								リンクを再発行
							</button>
						</form>
						<ConfirmAction
							action="?/revoke"
							fields={{ id: inv.id }}
							title="招待の取り消し"
							description={`${inv.email} 宛ての招待を取り消してよろしいですか？\n招待リンクは無効になります。`}
							confirmLabel="取り消す"
							triggerClass="btn btn-ghost btn-xs"
						>
							{#snippet trigger()}取り消し{/snippet}
						</ConfirmAction>
					</div>
				{/each}
				<p class="hint pt-2">再発行すると以前のリンクは無効になります</p>
			</div>
		{/if}
	</div>

	{#snippet moveButtons(action: string, id: string, i: number, total: number, name: string)}
		<form method="POST" {action} use:enhance class="row-meta flex">
			<input type="hidden" name="id" value={id} />
			<button
				type="submit"
				name="dir"
				value="up"
				class="icon-btn"
				disabled={i === 0}
				aria-label={`${name} を上へ`}
				title="上へ"
			>
				<ChevronUp />
			</button>
			<button
				type="submit"
				name="dir"
				value="down"
				class="icon-btn"
				disabled={i === total - 1}
				aria-label={`${name} を下へ`}
				title="下へ"
			>
				<ChevronDown />
			</button>
		</form>
	{/snippet}

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">課題種別</h2>
			<p class="card-desc">
				課題の種類です。課題の作成・詳細画面でタイトルの上から選べます。種別ごとに起票時の本文テンプレートを設定できます。削除すると、設定されていた課題は未設定になります
			</p>
		</div>
		{#if data.issueTypes.length > 0}
			<ul class="list">
				{#each data.issueTypes as t, i (t.id)}
					<li class="option-row">
						<span class="dot row-icon" style:--c={colorVar(t.color)}></span>
						{#if writable}
							<details class="edit">
								<summary>
									<span class="truncate">{t.name}</span>
									<Pencil size={14} class="shrink-0 text-muted-foreground" />
									<span class="sr-only">を編集</span>
								</summary>
								<form
									method="POST"
									action="?/updateIssueType"
									use:enhance={closeOnSuccess}
									class="edit-form"
								>
									<input type="hidden" name="id" value={t.id} />
									<div class="grid gap-2" style="grid-template-columns: minmax(0, 1fr) auto">
										<input
											class="input"
											name="name"
											aria-label={`${t.name} の名称`}
											required
											maxlength={50}
											value={t.name}
										/>
										<button type="submit" class="btn btn-outline">保存</button>
									</div>
									<ColorPicker name="color" value={t.color} label={`${t.name} の色`} />
									<div class="field">
										<label class="label" for={`issue-type-template-${t.id}`}>
											本文テンプレート
										</label>
										<textarea
											class="textarea"
											id={`issue-type-template-${t.id}`}
											name="template"
											rows="6"
											maxlength={50000}
											placeholder="## 背景&#10;&#10;## やること"
											value={t.template}></textarea>
										<p class="hint">この種別で起票するとき、本文に入ります（Markdown）</p>
									</div>
								</form>
							</details>
							{@render moveButtons('?/moveIssueType', t.id, i, data.issueTypes.length, t.name)}
							<ConfirmAction
								action="?/deleteIssueType"
								fields={{ id: t.id }}
								title="課題種別の削除"
								description={`課題種別「${t.name}」を削除してよろしいですか？\n設定されている課題は未設定になります。`}
								confirmLabel="削除する"
								triggerClass="btn btn-ghost btn-xs"
							>
								{#snippet trigger()}削除{/snippet}
							</ConfirmAction>
						{:else}
							<span class="min-w-0 flex-1 truncate">{t.name}</span>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
		{#if writable}
			<form method="POST" action="?/addIssueType" use:enhance class="grid gap-3">
				<div class="grid items-end gap-3" style="grid-template-columns: minmax(0, 1fr) auto">
					<div class="field">
						<label class="label" for="issue-type-name">課題種別名</label>
						<input
							class="input"
							id="issue-type-name"
							name="name"
							required
							maxlength={50}
							placeholder="例: 調査"
						/>
					</div>
					<button type="submit" class="btn btn-outline">追加</button>
				</div>
				<ColorPicker name="color" label="追加する課題種別の色" />
			</form>
		{/if}
	</div>

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">ステータス</h2>
			<p class="card-desc">
				課題の進み具合です。並び順はボードの列の順になります。「未着手」と「完了」は削除できません。削除すると、そのステータスの課題は「未着手」になります
			</p>
		</div>
		<ul class="list">
			{#each data.statuses as st, i (st.key)}
				<li class="option-row">
					<span class="dot row-icon" style:--c={colorVar(st.color)}></span>
					{#if writable}
						<details class="edit">
							<summary>
								<span class="truncate">{st.name}</span>
								<Pencil size={14} class="shrink-0 text-muted-foreground" />
								<span class="sr-only">を編集</span>
							</summary>
							<form
								method="POST"
								action="?/updateStatus"
								use:enhance={closeOnSuccess}
								class="edit-form"
							>
								<input type="hidden" name="id" value={st.key} />
								<div class="grid gap-2" style="grid-template-columns: minmax(0, 1fr) auto">
									<input
										class="input"
										name="name"
										aria-label={`${st.name} の名称`}
										required
										maxlength={50}
										value={st.name}
									/>
									<button type="submit" class="btn btn-outline">保存</button>
								</div>
								<ColorPicker name="color" value={st.color} label={`${st.name} の色`} />
							</form>
						</details>
						{@render moveButtons('?/moveStatus', st.key, i, data.statuses.length, st.name)}
						{#if FIXED_STATUSES.includes(st.key)}
							<span class="row-meta w-[52px] text-center text-xs text-muted-foreground">既定</span>
						{:else}
							<ConfirmAction
								action="?/deleteStatus"
								fields={{ id: st.key }}
								title="ステータスの削除"
								description={`ステータス「${st.name}」を削除してよろしいですか？\nこのステータスの課題は「未着手」になります。`}
								confirmLabel="削除する"
								triggerClass="btn btn-ghost btn-xs"
							>
								{#snippet trigger()}削除{/snippet}
							</ConfirmAction>
						{/if}
					{:else}
						<span class="min-w-0 flex-1 truncate">{st.name}</span>
					{/if}
				</li>
			{/each}
		</ul>
		{#if writable && data.statuses.length >= PROJECT_STATUS_MAX}
			<p class="hint">{STATUS_MAX_MESSAGE}</p>
		{:else if writable}
			<form method="POST" action="?/addStatus" use:enhance class="grid gap-3">
				<div class="grid items-end gap-3" style="grid-template-columns: minmax(0, 1fr) auto">
					<div class="field">
						<label class="label" for="status-name">ステータス名</label>
						<input
							class="input"
							id="status-name"
							name="name"
							required
							maxlength={50}
							placeholder="例: 保留"
						/>
					</div>
					<button type="submit" class="btn btn-outline">追加</button>
				</div>
				<ColorPicker name="color" label="追加するステータスの色" />
			</form>
		{/if}
	</div>

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">カテゴリー</h2>
			<p class="card-desc">
				課題を分類する項目です。削除すると、設定されていた課題は未設定になります
			</p>
		</div>
		{#if data.categories.length > 0}
			<ul class="list">
				{#each data.categories as c (c.id)}
					<li class="option-row">
						<Tag size={16} class="row-icon shrink-0 text-muted-foreground" />
						{#if writable}
							<details class="edit">
								<summary>
									<span class="truncate">{c.name}</span>
									<Pencil size={14} class="shrink-0 text-muted-foreground" />
									<span class="sr-only">を編集</span>
								</summary>
								<form
									method="POST"
									action="?/updateCategory"
									use:enhance={closeOnSuccess}
									class="edit-form"
									style="grid-template-columns: minmax(0, 1fr) auto"
								>
									<input type="hidden" name="id" value={c.id} />
									<input
										class="input"
										name="name"
										aria-label={`${c.name} の名称`}
										required
										maxlength={50}
										value={c.name}
									/>
									<button type="submit" class="btn btn-outline">保存</button>
								</form>
							</details>
						{:else}
							<span class="min-w-0 flex-1 truncate">{c.name}</span>
						{/if}
						{#if writable}
							<ConfirmAction
								action="?/deleteCategory"
								fields={{ id: c.id }}
								title="カテゴリーの削除"
								description={`カテゴリー「${c.name}」を削除してよろしいですか？\n設定されている課題は未設定になります。`}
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
			<form
				method="POST"
				action="?/addCategory"
				use:enhance
				class="grid items-end gap-3"
				style="grid-template-columns: minmax(0, 1fr) auto"
			>
				<div class="field">
					<label class="label" for="category-name">カテゴリー名</label>
					<input
						class="input"
						id="category-name"
						name="name"
						required
						maxlength={50}
						placeholder="例: フロントエンド"
					/>
				</div>
				<button type="submit" class="btn btn-outline">追加</button>
			</form>
		{/if}
	</div>

	<div class="card">
		<div class="card-head">
			<h2 class="card-title">マイルストーン</h2>
			<p class="card-desc">
				リリースなどの節目です。完了にすると課題の選択肢から外れます。削除すると、設定されていた課題は未設定になります
			</p>
		</div>
		{#if data.milestones.length > 0}
			<ul class="list">
				{#each data.milestones as m (m.id)}
					<li class="option-row">
						{#if m.completedAt}
							<CircleCheck size={16} class="row-icon shrink-0" style="color: var(--c-green)" />
						{:else}
							<Flag size={16} class="row-icon shrink-0 text-muted-foreground" />
						{/if}
						{#if writable}
							<details class="edit">
								<summary>
									<span class="truncate" class:text-muted-foreground={m.completedAt}>{m.name}</span>
									<Pencil size={14} class="shrink-0 text-muted-foreground" />
									<span class="sr-only">を編集</span>
								</summary>
								<form
									method="POST"
									action="?/updateMilestone"
									use:enhance={closeOnSuccess}
									class="edit-form"
									style="grid-template-columns: minmax(0, 1fr) 160px auto"
								>
									<input type="hidden" name="id" value={m.id} />
									<input
										class="input"
										name="name"
										aria-label={`${m.name} の名称`}
										required
										maxlength={50}
										value={m.name}
									/>
									<input
										class="input"
										name="releaseDate"
										type="date"
										aria-label={`${m.name} の予定日`}
										value={m.releaseDate ?? ''}
									/>
									<button type="submit" class="btn btn-outline">保存</button>
								</form>
							</details>
						{:else}
							<span class="min-w-0 flex-1 truncate" class:text-muted-foreground={m.completedAt}>
								{m.name}
							</span>
						{/if}
						<span class="row-meta text-[0.8125rem] text-muted-foreground tabular-nums">
							{m.completedAt ? '完了 · ' : ''}{m.releaseDate
								? `${m.releaseDate.replaceAll('-', '/')} リリース`
								: '日付なし'}
						</span>
						{#if writable}
							<form method="POST" action="?/completeMilestone" use:enhance class="row-meta">
								<input type="hidden" name="id" value={m.id} />
								<input type="hidden" name="completed" value={String(!m.completedAt)} />
								<button type="submit" class="btn btn-ghost btn-xs">
									{#if m.completedAt}<RotateCcw />未完了に戻す{:else}<CircleCheck />完了にする{/if}
								</button>
							</form>
							<ConfirmAction
								action="?/deleteMilestone"
								fields={{ id: m.id }}
								title="マイルストーンの削除"
								description={`マイルストーン「${m.name}」を削除してよろしいですか？\n設定されている課題は未設定になります。`}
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
			<form
				method="POST"
				action="?/addMilestone"
				use:enhance
				class="grid items-end gap-3"
				style="grid-template-columns: minmax(0, 1fr) 160px auto"
			>
				<div class="field">
					<label class="label" for="milestone-name">マイルストーン名</label>
					<input
						class="input"
						id="milestone-name"
						name="name"
						required
						maxlength={50}
						placeholder="例: v1.0"
					/>
				</div>
				<div class="field">
					<label class="label" for="milestone-date">リリース日</label>
					<input class="input" id="milestone-date" name="releaseDate" type="date" />
				</div>
				<button type="submit" class="btn btn-outline">追加</button>
			</form>
		{/if}
	</div>

	<CustomFieldSettings customFields={data.customFields} issueTypes={data.issueTypes} {writable} />

	<WebhookSettings
		webhooks={data.webhooks}
		{writable}
		test={form && 'webhookTest' in form ? form.webhookTest : null}
	/>

	{#if writable}<BacklogIssueImport projectKey={data.project.key} />{/if}

	<div
		class="card flex-row flex-wrap items-center justify-between gap-4"
		style="padding: 20px 24px"
	>
		<div class="grid gap-1">
			<h2 class="card-title">アーカイブ</h2>
			<p class="card-desc">
				{data.project.archivedAt
					? 'アーカイブを解除すると課題の追加・編集ができるようになります'
					: '一覧の「アーカイブ済み」に移動し、課題は閲覧のみになります'}
			</p>
		</div>
		{#if data.project.archivedAt}
			<form method="POST" action="?/archive" use:enhance>
				<input type="hidden" name="archived" value="false" />
				<button type="submit" class="btn btn-outline"><ArchiveRestore />アーカイブを解除</button>
			</form>
		{:else}
			<ConfirmAction
				action="?/archive"
				fields={{ archived: 'true' }}
				title="プロジェクトのアーカイブ"
				description={`「${data.project.name}」をアーカイブしてよろしいですか？\n課題の追加・編集ができなくなります。`}
				confirmLabel="アーカイブする"
				triggerClass="btn btn-outline"
			>
				{#snippet trigger()}<Archive />アーカイブする{/snippet}
			</ConfirmAction>
		{/if}
	</div>
</section>

<style>
	.list {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.section-title {
		margin: 0;
		font-size: 0.875rem;
		font-weight: 600;
	}
	.team {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 0;
		border-bottom: 1px solid var(--border);
	}
	.member {
		display: grid;
		grid-template-columns: 32px minmax(0, 1fr) auto auto auto;
		align-items: center;
		gap: 12px;
		padding: 10px 0;
		border-bottom: 1px solid var(--border);
	}
	.source {
		max-width: 16rem;
	}
	/* 狭い画面では、出どころを名前の下の行に回す */
	@media (max-width: 560px) {
		.member {
			grid-template-columns: 32px minmax(0, 1fr) auto auto;
		}
		.source {
			grid-column: 2 / -1;
			grid-row: 2;
			max-width: none;
		}
	}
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
	.dot {
		flex-shrink: 0;
		width: 12px;
		height: 12px;
		border-radius: 999px;
		background: var(--c);
	}
	.option-row:has(details[open]) .dot {
		margin-top: 13px;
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
		margin: 10px 0 8px;
	}
	.edit-form {
		display: grid;
		gap: 8px;
		padding-bottom: 8px;
	}
	.invite {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 12px;
		padding: 8px 0;
		border-top: 1px solid var(--border);
	}
</style>
