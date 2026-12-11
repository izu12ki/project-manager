<script lang="ts">
	import './layout.css';
	import { afterNavigate, onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { ChevronRight, PanelLeft } from '@lucide/svelte';
	import { goToLogin } from '#lib/login-url.ts';
	import AppSidebar from '#lib/components/AppSidebar.svelte';
	import NavProgress from '#lib/components/NavProgress.svelte';
	import TactLogo from '#lib/components/TactLogo.svelte';
	import ThemeToggle from '#lib/components/ThemeToggle.svelte';
	import ImageLightbox from '#lib/components/ImageLightbox.svelte';
	import Toaster from '#lib/components/Toaster.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	// 静的な枠の読み込み中の表示（app.html）。kit は画面を描いても枠の中身を消さないので、最初の描画で消す
	onMount(() => document.getElementById('boot-progress')?.remove());

	const isMobile = new MediaQuery('max-width: 767px');
	let sidebarOpen = $state(true);
	let mobileOpen = $state(false);
	afterNavigate(() => (mobileOpen = false));

	// セッション切れ（別のタブでのログアウト・無効化・期限切れ）の後に画面のデータ（__data.json）を読むと、
	// サーバーは 401 を返す（hooks.server.ts）。ページを読み込んだ直後の読み込みなら、kit はそれをエラーの画面として
	// 描く（page.status が 401）ので、ここでログイン画面へ移る。同じ URL を読み込み直しても静的な枠がまた返るだけで、
	// ログインにはたどり着けない。
	// アプリ内の移動の読み込みが 401 のときは、kit は取り直してから移動先の URL をページごと読み込む（静的な枠が返る）。
	// ログイン画面へ移るのは、その読み込みも 401 になってここに来たとき。
	// `replace` なので、戻るボタンで同じ画面に戻って閉じ込められない。
	// その間、残っているログイン中の人のデータでサイドバーを出さない
	const signedOut = $derived(page.status === 401);
	$effect(() => {
		if (signedOut) goToLogin();
	});

	// load のデータ取得後（DOM 更新直前）に呼ばれる。ただし描画中に取得する（remote functions の query を
	// await する）ページでは、その取得が終わるまで遷移が完了しない。アニメーションの間ブラウザは画面を止めるので、
	// 待つ間に読み込み中のバーも出ず、操作も効かなくなる。すぐ終わらない遷移ではアニメーションをやめて画面を戻す
	onNavigate((navigation) => {
		if (!document.startViewTransition) return;
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		return new Promise((resolve) => {
			const transition = document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
			// 読み込み中のバー（NavProgress）が出始めるのと同じ 120ms
			const skip = setTimeout(() => transition.skipTransition(), 120);
			const done = () => clearTimeout(skip);
			transition.updateCallbackDone.then(done, done);
			// 次の遷移に中断されると、これらは reject されてアニメーションが飛ばされる。それでよいので未処理の例外にしない。
			// コールバックの中で中断を握りつぶすと、飛ばされるはずのアニメーションが残り、直後のドラッグを横取りする
			transition.ready.catch(() => {});
			transition.updateCallbackDone.catch(() => {});
			transition.finished.catch(() => {});
		});
	});

	function toggleSidebar() {
		if (isMobile.current) mobileOpen = !mobileOpen;
		else sidebarOpen = !sidebarOpen;
	}

	type Crumb = { label: string; href?: string };
	const crumbs = $derived.by((): Crumb[] => {
		const path = page.url.pathname;
		const home = { label: 'プロジェクト', href: '/' };
		if (path === '/admin/projects/new') return [home, { label: '新規プロジェクト' }];
		if (path.startsWith('/admin/users')) return [{ label: '管理' }, { label: 'ユーザー' }];
		if (path === '/admin/teams') return [{ label: '管理' }, { label: 'チーム' }];
		if (path.startsWith('/admin/teams/'))
			return [{ label: '管理' }, { label: 'チーム', href: '/admin/teams' }];
		if (path === '/admin/settings') return [{ label: '管理' }, { label: '設定' }];
		if (path === '/account') return [{ label: 'アカウント' }];
		if (path === '/notifications') return [{ label: '通知' }];
		if (path === '/issues') return [{ label: '自分の課題' }];
		if (path === '/watching') return [{ label: 'ウォッチ中' }];
		if (path === '/emoji') return [{ label: 'カスタム絵文字' }];
		if (/^\/projects\/[^/]+\/attachments\/[^/]+$/.test(path))
			return [home, { label: '添付ファイル' }];
		const project = page.data.project as { key: string; name: string } | undefined;
		if (project) {
			const base = `/projects/${project.key}`;
			const pc = { label: project.name, href: base };
			const rest = path.slice(base.length);
			if (rest === '/board') return [home, pc, { label: 'ボード' }];
			if (rest === '/timeline') return [home, pc, { label: 'タイムライン' }];
			if (rest === '/settings') return [home, pc, { label: '設定' }];
			if (rest === '/issues/new') return [home, pc, { label: '新規課題' }];
			const m = rest.match(/^\/issues\/(\d+)$/);
			if (m) return [home, pc, { label: `${project.key}-${m[1]}` }];
			return [home, pc, { label: '課題一覧' }];
		}
		return [{ label: 'プロジェクト' }];
	});
</script>

<svelte:head>
	<title>Tact</title>
</svelte:head>

<Toaster />
<ImageLightbox />
<NavProgress />

{#if data.user && !signedOut}
	<div class="shell" data-sidebar={sidebarOpen ? 'open' : 'closed'}>
		{#if mobileOpen && isMobile.current}
			<div class="scrim" aria-hidden="true" onclick={() => (mobileOpen = false)}></div>
		{/if}
		<AppSidebar
			user={data.user}
			projects={data.projects}
			unread={data.unread}
			{mobileOpen}
			inert={isMobile.current && !mobileOpen}
		/>
		<div class="column">
			<header class="topbar">
				<button
					type="button"
					class="icon-btn"
					aria-label="サイドバーを開閉"
					aria-expanded={isMobile.current ? mobileOpen : sidebarOpen}
					onclick={toggleSidebar}
				>
					<PanelLeft />
				</button>
				<span class="divider"></span>
				<nav aria-label="パンくずリスト" class="crumbs">
					{#each crumbs as c, i (i)}
						{#if i > 0}<ChevronRight size={14} color="var(--muted-foreground)" />{/if}
						{#if c.href && i < crumbs.length - 1}
							<a href={c.href} class="crumb">{c.label}</a>
						{:else}
							<span
								class="crumb"
								class:current={i === crumbs.length - 1}
								aria-current={i === crumbs.length - 1 ? 'page' : undefined}
							>
								{c.label}
							</span>
						{/if}
					{/each}
				</nav>
			</header>
			<main class="content">
				<div class="container">
					{@render children()}
				</div>
			</main>
		</div>
	</div>
{:else}
	<div class="auth">
		<div class="auth-theme"><ThemeToggle /></div>
		<main class="auth-inner">
			<div class="auth-brand">
				<span class="auth-logo"><TactLogo size={28} /></span>Tact
			</div>
			{@render children()}
		</main>
	</div>
{/if}

<style>
	.shell {
		display: flex;
		min-height: 100vh;
	}
	.scrim {
		position: fixed;
		inset: 0;
		background: var(--overlay);
		z-index: 39;
	}
	.column {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.topbar {
		height: 48px;
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 16px;
		border-bottom: 1px solid var(--border);
		position: sticky;
		top: 0;
		z-index: 20;
		background: var(--card);
		view-transition-name: topbar;
	}
	.divider {
		width: 1px;
		height: 16px;
		margin: 0 4px;
		background: var(--border);
	}
	.crumbs {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}
	.crumb {
		color: var(--muted-foreground);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	a.crumb:hover,
	.crumb.current {
		color: var(--foreground);
	}
	.content {
		flex: 1;
		padding: 20px clamp(16px, 2.5vw, 32px) 96px;
	}
	.container {
		max-width: 1240px;
		margin: 0 auto;
		display: grid;
		gap: 24px;
	}
	/* 課題詳細ページは 2 カラムなので、大きい画面では幅を広く取る */
	@media (min-width: 1400px) {
		.container:has(:global(.detail:not(.sheet))) {
			max-width: 1440px;
		}
	}
	.auth {
		min-height: 100vh;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 24px;
		position: relative;
	}
	.auth-theme {
		position: absolute;
		top: 16px;
		right: 16px;
	}
	.auth-inner {
		width: 100%;
		max-width: 400px;
		display: flex;
		flex-direction: column;
		gap: 24px;
	}
	.auth-brand {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		font-weight: 600;
		font-size: 0.9375rem;
	}
	.auth-logo {
		flex-shrink: 0;
	}
	/* 認証画面のカード（各ページの .auth-card） */
	.auth-inner :global(.auth-card) {
		gap: 24px;
	}
	.auth-inner :global(.auth-head) {
		display: grid;
		gap: 6px;
		text-align: center;
	}
	.auth-inner :global(.auth-head h1) {
		margin: 0;
		font-size: 1.25rem;
		font-weight: 600;
	}
	.auth-inner :global(.auth-head p) {
		margin: 0;
		color: var(--muted-foreground);
	}
	.auth-inner :global(.auth-form) {
		display: grid;
		gap: 20px;
	}
</style>
