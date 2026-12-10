<script lang="ts">
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();

	// パスワードを送るフォーム（use:enhance={withPasswordKeys(…)}）の送信ボタン。画面はブラウザで描く（ssr = false）ので、
	// ボタンが出た時点でフォームの use:enhance も付いており、パスワードが鍵に置き換わらずに送られることはない。
	// それでも生のパスワードが届いたら、サーバーが NO_PASSWORD_KEY で断る
</script>

<button type="submit" class="btn btn-primary">{@render children()}</button>
