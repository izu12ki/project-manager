<script lang="ts">
	// Tact のロゴ（指揮棒と、振った軌跡）。src/lib/assets/favicon.svg とドキュメントのロゴも同じ図形
	let { size = 32 }: { size?: number } = $props();
	// 同じページに複数置いてもグラデーションの id がぶつからないように
	const uid = $props.id();
</script>

<svg
	xmlns="http://www.w3.org/2000/svg"
	viewBox="0 0 32 32"
	width={size}
	height={size}
	aria-hidden="true"
>
	<defs>
		<linearGradient id="{uid}-bg" x1="0" y1="0" x2="1" y2="1">
			<stop offset="0" stop-color="#4f8dff" />
			<stop offset="1" stop-color="#2643c9" />
		</linearGradient>
	</defs>
	<rect width="32" height="32" rx="8" fill="url(#{uid}-bg)" />
	<rect x="1" y="1" width="30" height="15" rx="7.5" fill="#fff" opacity=".07" />
	<path
		d="M7.5 14C10 7.8 16.8 6.2 22.6 9.6"
		fill="none"
		stroke="#fff"
		stroke-opacity=".5"
		stroke-width="1.8"
		stroke-linecap="round"
	/>
	<path d="M10.6 23.2 23 9.8" stroke="#fff" stroke-width="2" stroke-linecap="round" />
	<circle cx="9.9" cy="24" r="3" fill="#fff" />
</svg>

<style>
	svg {
		display: block;
	}
</style>
