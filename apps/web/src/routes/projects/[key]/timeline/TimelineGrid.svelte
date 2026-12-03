<script lang="ts" generics="T extends TimelineIssue & { title: string; canEdit: boolean }">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { DONE_STATUS, statusColor, statusName } from '#lib/labels.ts';
	import {
		applyDrag,
		barSpan,
		dayCells,
		CLICK_SLOP,
		diffDays,
		dragDelta,
		firstRows,
		monthLabel,
		shortDate,
		weekday,
		type Dated,
		type DragMode,
		type IssueGroup,
		type TimelineIssue,
		type ViewRange
	} from '#lib/timeline.ts';

	interface Props {
		projectKey: string;
		groups: IssueGroup<T>[];
		range: ViewRange;
		today: string;
		onsave?: (item: T, next: Dated) => void;
		/** 課題名・バーのクリックで詳細をシート表示する。未指定なら詳細ページへ遷移する */
		onopen?: (item: T) => void;
		/** シートで開いている課題の番号（行を強調する） */
		selected?: number | null;
	}
	let { projectKey, groups, range, today, onsave, onopen, selected = null }: Props = $props();

	// 最初の描画（サーバーでの描画と、ブラウザでのその引き継ぎ）では先頭の FIRST_ROWS 行だけを出し、描画の後に残りを出す。
	// 課題の多いプロジェクトでは行が 300 件まであり、サーバーで HTML を組み立てる CPU 時間が Workers の無料プランの
	// 10ms に効くため（手元の計測で、3,000 件のプロジェクトで約 1.3ms、HTML は 348KB → 160KB）。60 行あれば、ふつうの
	// 画面の高さでは残りは見えない位置にある。ブラウザでも最初は同じ行数で描くので、サーバーの HTML と食い違わない
	const FIRST_ROWS = 60;
	let allRows = $state(false);
	onMount(() => {
		allRows = true;
	});
	const shownGroups = $derived(allRows ? groups : firstRows(groups, FIRST_ROWS));

	/** 課題名の列幅。ドラッグで変えられ、ブラウザに記憶する */
	const LABEL_W_DEFAULT = 240;
	const LABEL_W_MIN = 160;
	const LABEL_W_MAX = 640;
	const LABEL_W_KEY = 'timeline-label-width';
	const clampLabel = (w: number) => Math.round(Math.min(LABEL_W_MAX, Math.max(LABEL_W_MIN, w)));
	let labelW = $state(LABEL_W_DEFAULT);
	$effect(() => {
		try {
			const saved = Number(localStorage.getItem(LABEL_W_KEY));
			if (saved) labelW = clampLabel(saved);
		} catch {
			// ストレージが使えなければ既定幅のまま
		}
	});
	function saveLabelW() {
		try {
			localStorage.setItem(LABEL_W_KEY, String(labelW));
		} catch {
			// 記憶できなくても今回の表示には影響しない
		}
	}
	let resize = $state<{ startX: number; startW: number } | null>(null);
	function beginResize(e: PointerEvent) {
		if (e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		resize = { startX: e.clientX, startW: labelW };
	}
	function resizeKey(e: KeyboardEvent) {
		const step = e.shiftKey ? 40 : 10;
		if (e.key === 'ArrowLeft') labelW = clampLabel(labelW - step);
		else if (e.key === 'ArrowRight') labelW = clampLabel(labelW + step);
		else return;
		e.preventDefault();
		saveLabelW();
	}

	/** カレンダーの横スクロールは画面下部に固定したバーで操作する（本体のスクロールと同期） */
	let scroller = $state<HTMLDivElement>();
	let hbar = $state<HTMLDivElement>();
	function syncScroll(from: HTMLDivElement | undefined, to: HTMLDivElement | undefined) {
		if (from && to && to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft;
	}
	/** 伸縮の取っ手をバーの内側にも 4px ずつ入れて、なお掴める中央が残る最小のバー幅。これより短いバーでは取っ手を外側だけに置く */
	const MIN_GRIP_W = 24;
	const WEEKDAYS = '日月火水木金土';
	const cells = $derived(dayCells(range));
	const wide = $derived(range.dayWidth >= 24);
	const months = $derived(
		cells
			.filter((c) => c.monthStart)
			.map((c, i, all) => ({
				date: c.date,
				col: c.col,
				span: (all[i + 1]?.col ?? range.days) - c.col
			}))
	);
	/**
	 * 寸法は --timeline-unit（layout.css）を単位にし、文字サイズの設定に合わせてカレンダーも拡大する。
	 * 1 日の幅は標準で range.dayWidth px
	 */
	const dayW = $derived(`calc(${range.dayWidth / 16} * var(--timeline-unit))`);
	const colW = (cols: number) => `calc(${cols} * var(--day-w))`;
	/** 1 日の実際の幅（px）。文字サイズの設定で変わるので、ドラッグの開始時に見出しの日付から測る */
	function measureDayPx() {
		return canvas?.querySelector('.day')?.getBoundingClientRect().width || range.dayWidth;
	}
	const colOf = (date: string) => diffDays(range.from, date);
	const inRange = (date: string | null): date is string =>
		!!date && date >= range.from && date <= range.to;
	const period = (d: Dated) => {
		const s = d.startDate ?? d.dueDate;
		const e = d.dueDate ?? d.startDate;
		return s === e ? shortDate(s!) : `${shortDate(s!)} – ${shortDate(e!)}`;
	};
	const tooltip = (item: T) =>
		[
			`${projectKey}-${item.number} ${item.title}`,
			period(item),
			`${statusName(page.data.statuses, item.status)} / ${item.assignees.map((u) => u.name).join('、') || '未割当'}`
		].join('\n');
	const href = (item: T) => `/projects/${projectKey}/issues/${item.number}`;

	type Drag = {
		item: T;
		mode: DragMode;
		startX: number;
		startY: number;
		dayPx: number;
		delta: number;
		moved: boolean;
	};
	let drag = $state<Drag | null>(null);
	let canvas = $state<HTMLDivElement>();
	/** ドラッグ直後のクリック（リンク遷移）を 1 回だけ止める */
	let suppressClick = false;

	function begin(e: PointerEvent, item: T, mode: Drag['mode']) {
		if (!item.canEdit || !onsave || e.button !== 0) return;
		// リンクのネイティブなドラッグと文字選択を止める（click は止まらない）
		e.preventDefault();
		e.stopPropagation();
		drag = {
			item,
			mode,
			startX: e.clientX,
			startY: e.clientY,
			dayPx: measureDayPx(),
			delta: 0,
			moved: false
		};
	}

	function move(e: PointerEvent) {
		if (resize) {
			labelW = clampLabel(resize.startW + e.clientX - resize.startX);
			return;
		}
		if (!drag) return;
		const dx = e.clientX - drag.startX;
		const dy = e.clientY - drag.startY;
		drag.moved ||= Math.hypot(dx, dy) >= CLICK_SLOP;
		drag.delta = dragDelta(dx, drag.dayPx);
	}

	function end() {
		if (resize) {
			resize = null;
			saveLabelW();
			return;
		}
		const d = drag;
		drag = null;
		if (!d) {
			// Escape で中止した操作は、離した位置のリンクへ遷移させない
			if (suppressClick) setTimeout(() => (suppressClick = false));
			return;
		}
		if (!d.moved || !onsave) return;
		suppressClick = true;
		setTimeout(() => (suppressClick = false));
		const next = applyDrag(d.item, d.mode, d.delta);
		if (next.startDate !== d.item.startDate || next.dueDate !== d.item.dueDate)
			onsave(d.item, next);
	}

	/** 修飾キー付き・中クリックはブラウザの既定（新しいタブなど）に任せる。ドラッグ直後のクリックは無視する */
	function openSheet(e: MouseEvent, item: T) {
		if (suppressClick) {
			e.preventDefault();
			return;
		}
		if (!onopen || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		onopen(item);
	}

	/** ドラッグ中のバーは移動後の日付で描く */
	const shown = (item: T): Dated =>
		drag?.moved && drag.item.id === item.id ? applyDrag(item, drag.mode, drag.delta) : item;
</script>

<svelte:window
	onpointermove={move}
	onpointerup={end}
	onpointercancel={() => {
		resize = null;
		drag = null;
		suppressClick = false;
	}}
	onkeydown={(e) => {
		if (e.key === 'Escape' && drag) {
			suppressClick = true;
			drag = null;
		}
	}}
/>

<div class="grid-wrap" class:resizing={!!resize} style:--label-w="{labelW}px" style:--day-w={dayW}>
	<div class="scroller" bind:this={scroller} onscroll={() => syncScroll(scroller, hbar)}>
		<div class="canvas" bind:this={canvas} style:width="calc({labelW}px + {colW(range.days)})">
			<div class="head">
				<div class="row months">
					<div class="name"></div>
					<div class="track">
						{#each months as m (m.date)}
							<div class="month" style:left={colW(m.col)} style:width={colW(m.span)}>
								<span>{monthLabel(m.date, m.span * range.dayWidth, wide)}</span>
							</div>
						{/each}
					</div>
				</div>
				<div class="row days">
					<div class="name">
						<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
						<div
							class="resizer"
							role="separator"
							aria-orientation="vertical"
							aria-label="課題名の列幅"
							aria-valuemin={LABEL_W_MIN}
							aria-valuemax={LABEL_W_MAX}
							aria-valuenow={labelW}
							tabindex="0"
							title="ドラッグで列幅を変更（ダブルクリックで元に戻す）"
							data-testid="label-resizer"
							onpointerdown={beginResize}
							ondblclick={() => {
								labelW = LABEL_W_DEFAULT;
								saveLabelW();
							}}
							onkeydown={resizeKey}
						></div>
					</div>
					<div class="track gridlines" class:fine={!wide}>
						{#each cells as c (c.date)}
							<div
								class="day"
								class:off={c.off}
								style:left={colW(c.col)}
								style:width={colW(1)}
								data-date={c.date}
								title={c.holiday}
							>
								{#if wide}
									<span>{Number(c.date.slice(8))}</span>
									<small>{WEEKDAYS[weekday(c.date)]}</small>
								{:else if weekday(c.date) === 1}
									<span class="tick">{shortDate(c.date)}</span>
								{/if}
							</div>
						{/each}
					</div>
				</div>
			</div>

			<div class="body">
				<div class="overlay gridlines" class:fine={!wide} aria-hidden="true">
					{#each cells as c (c.date)}
						{#if c.off}
							<div class="offday" style:left={colW(c.col)} style:width={colW(1)}></div>
						{/if}
					{/each}
					{#if inRange(today)}
						<div class="today" style:left={colW(colOf(today) + 0.5)}></div>
					{/if}
				</div>

				{#each shownGroups as g (g.key)}
					<div class="group">
						{#if g.label !== null}
							<div class="row group-head">
								<div class="name">
									<span class="truncate">{g.label}</span>
									<span class="count" title="完了 / 全体">{g.done}/{g.total}</span>
								</div>
								<div class="track"></div>
							</div>
						{/if}
						{#each g.items as item (item.id)}
							{@const dates = shown(item)}
							{@const span = barSpan(dates, range)}
							{@const resizable = item.canEdit && !!onsave && span?.kind === 'in'}
							{@const narrow =
								span?.kind === 'in' &&
								(span.endCol - span.startCol + 1) * range.dayWidth < MIN_GRIP_W}
							<div class="row" class:selected={selected === item.number}>
								<div class="name">
									<a
										href={href(item)}
										class="open"
										data-testid={`open-${item.number}`}
										onclick={(e) => openSheet(e, item)}
									>
										<span class="mono key">{projectKey}-{item.number}</span>
										<span class="truncate">{item.title}</span>
									</a>
								</div>
								<div class="track">
									{#if span?.kind === 'in'}
										<a
											href={href(item)}
											class="bar"
											class:editable={item.canEdit && !!onsave}
											class:dragging={drag?.moved && drag.item.id === item.id}
											class:done={item.status === DONE_STATUS}
											class:clip-start={span.clippedStart}
											class:clip-end={span.clippedEnd}
											class:open-start={span.missingStart}
											class:open-end={span.missingDue}
											class:narrow
											style:--l={span.startCol}
											style:--w={span.endCol - span.startCol + 1}
											style:--c={statusColor(page.data.statuses, item.status)}
											data-testid={`bar-${item.number}`}
											data-start={dates.startDate ?? ''}
											data-due={dates.dueDate ?? ''}
											title={tooltip(item)}
											draggable="false"
											onpointerdown={(e) => begin(e, item, 'move')}
											onclick={(e) => openSheet(e, item)}
										>
											<span class="bar-text">{projectKey}-{item.number}</span>
										</a>
										<!-- 伸縮の取っ手はバーの外側（バーは overflow: hidden）に置き、短いバーでも掴めるようにする -->
										{#if resizable && !span.clippedStart}
											<!-- svelte-ignore a11y_no_static_element_interactions -->
											<span
												class="handle start"
												class:narrow
												data-handle="start"
												data-number={item.number}
												style:left={colW(span.startCol)}
												style:--c={statusColor(page.data.statuses, item.status)}
												onpointerdown={(e) => begin(e, item, 'start')}
											></span>
										{/if}
										{#if resizable && !span.clippedEnd}
											<!-- svelte-ignore a11y_no_static_element_interactions -->
											<span
												class="handle end"
												class:narrow
												data-handle="end"
												data-number={item.number}
												style:left={colW(span.endCol + 1)}
												style:--c={statusColor(page.data.statuses, item.status)}
												onpointerdown={(e) => begin(e, item, 'end')}
											></span>
										{/if}
										{#if drag?.moved && drag.item.id === item.id}
											<span class="drag-label" style:left={colW(span.startCol)} style:top="-2px">
												{period(dates)}
											</span>
										{/if}
									{/if}
								</div>
							</div>
						{/each}
						{#if inRange(g.releaseDate)}
							<div
								class="release"
								style:left="calc(var(--label-w) + {colW(colOf(g.releaseDate) + 0.5)})"
								title={`${g.label} リリース ${shortDate(g.releaseDate)}`}
							>
								<span>{g.label}</span>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	</div>
	<div class="hbar">
		<div
			class="hbar-scroll"
			bind:this={hbar}
			data-testid="timeline-hscroll"
			onscroll={() => syncScroll(hbar, scroller)}
		>
			<div style:width={colW(range.days)}></div>
		</div>
	</div>
</div>

<style>
	/* 親の grid の中でカレンダーの幅に引き伸ばされず、ページ幅に収まるようにする */
	.grid-wrap {
		min-width: 0;
	}
	.scroller {
		overflow-x: auto;
		/* 横スクロールバーは下の .hbar に任せる */
		scrollbar-width: none;
		border: 1px solid var(--border);
		border-radius: var(--radius-md) var(--radius-md) 0 0;
		background: var(--card);
	}
	.scroller::-webkit-scrollbar {
		display: none;
	}
	/* カレンダー部分の下に、画面下端へ張り付く横スクロールバー */
	.hbar {
		position: sticky;
		bottom: 0;
		z-index: 5;
		border: 1px solid var(--border);
		border-top: 0;
		border-radius: 0 0 var(--radius-md) var(--radius-md);
		background: var(--card);
	}
	/* カレンダー部分の幅だけに出す */
	.hbar-scroll {
		margin-left: var(--label-w);
		overflow-x: auto;
		overflow-y: hidden;
	}
	.hbar-scroll > div {
		height: 1px;
	}
	/* macOS のオーバーレイ表示でも常に見えるようにする */
	.hbar-scroll::-webkit-scrollbar {
		height: 18px;
	}
	.hbar-scroll::-webkit-scrollbar-track {
		background: color-mix(in oklch, var(--c-gray) 10%, var(--card));
	}
	.hbar-scroll::-webkit-scrollbar-thumb {
		border: 4px solid transparent;
		border-radius: 9px;
		background-clip: padding-box;
		background-color: color-mix(in oklch, var(--muted-foreground) 50%, transparent);
	}
	.hbar-scroll::-webkit-scrollbar-thumb:hover {
		background-color: color-mix(in oklch, var(--muted-foreground) 75%, transparent);
	}
	/* * を scoped にすると、すべての要素にスコープのクラスが付く */
	.resizing,
	.resizing :global(*) {
		cursor: col-resize !important;
		user-select: none;
	}
	.resizer {
		position: absolute;
		top: calc(-1.5 * var(--timeline-unit));
		right: -4px;
		bottom: 0;
		z-index: 4;
		width: 8px;
		cursor: col-resize;
		touch-action: none;
	}
	.resizer:hover,
	.resizer:focus-visible,
	.resizing .resizer {
		outline: none;
		background: linear-gradient(to right, transparent 3px, var(--primary) 3px 5px, transparent 5px);
	}
	.canvas {
		position: relative;
		min-width: 100%;
	}
	/* 見出しの文字は月の幅に収まる形を選ぶ（monthLabel）。それでもはみ出す分は隣の月に重ねずに切る（clip は sticky を妨げない） */
	.month {
		position: absolute;
		top: 0;
		bottom: 0;
		overflow: clip;
		padding: 0 6px;
		border-left: 1px solid var(--border);
		font-size: calc(0.75 * var(--timeline-unit));
		font-weight: 600;
		line-height: calc(1.5 * var(--timeline-unit));
		white-space: nowrap;
	}
	/* 横スクロールで月の始まりが隠れても、月名はタイトル列の右に残す */
	.month span {
		position: sticky;
		left: calc(var(--label-w) + 6px);
	}
	.day {
		position: absolute;
		top: 0;
		bottom: 0;
		display: flex;
		align-items: baseline;
		justify-content: center;
		gap: 1px;
		font-size: calc(0.6875 * var(--timeline-unit));
		line-height: calc(1.5 * var(--timeline-unit));
		white-space: nowrap;
	}
	.day small {
		font-size: calc(0.5625 * var(--timeline-unit));
	}
	.day.off {
		color: var(--muted-foreground);
		background: color-mix(in oklch, var(--c-gray) 14%, transparent);
	}
	.day .tick {
		position: absolute;
		left: 0;
	}
	.body {
		position: relative;
	}
	.overlay {
		position: absolute;
		top: 0;
		bottom: 0;
		left: var(--label-w);
		right: 0;
		pointer-events: none;
	}
	/* 日の仕切り。各日の左端に 1px の線を引く（週スケールは細かいので薄く） */
	.gridlines {
		--line: var(--border);
		background-image: repeating-linear-gradient(
			to right,
			var(--line) 0 1px,
			transparent 1px var(--day-w)
		);
	}
	.gridlines.fine {
		--line: color-mix(in oklch, var(--border) 55%, transparent);
	}
	.offday {
		position: absolute;
		top: 0;
		bottom: 0;
		background: color-mix(in oklch, var(--c-gray) 14%, transparent);
	}
	.today {
		position: absolute;
		top: 0;
		bottom: 0;
		border-left: 2px dotted var(--primary);
	}
	.count {
		margin-left: auto;
		flex-shrink: 0;
		font-size: calc(0.75 * var(--timeline-unit));
		font-weight: 400;
		color: var(--muted-foreground);
	}
	/*
	 * 行の中の要素（数百行になる）は、svelte のスコープのクラスを付けない（.grid-wrap の下の :global）。
	 * クラスの文字列だけで HTML が 60KB ほど増え、サーバーでの描画が延びるため。このコンポーネントの中に
	 * 子のコンポーネントはないので、ここのクラスがほかの要素に当たることはない
	 */
	.grid-wrap :global {
		.row {
			display: grid;
			grid-template-columns: var(--label-w) 1fr;
			height: calc(2 * var(--timeline-unit));
			border-bottom: 1px solid var(--border);
		}

		.name {
			position: sticky;
			left: 0;
			z-index: 3;
			display: flex;
			align-items: center;
			gap: 6px;
			min-width: 0;
			padding: 0 8px;
			background: var(--card);
			border-right: 1px solid var(--border);
			font-size: calc(0.8125 * var(--timeline-unit));
		}

		.track {
			position: relative;
		}

		.head .row {
			height: calc(1.5 * var(--timeline-unit));
		}

		.group {
			position: relative;
		}

		.group-head .name {
			font-weight: 600;
		}

		.key {
			flex-shrink: 0;
			font-size: calc(0.75 * var(--timeline-unit));
			color: var(--muted-foreground);
		}

		.open {
			display: flex;
			flex: 1;
			align-items: center;
			gap: 6px;
			align-self: stretch;
			min-width: 0;
			color: inherit;
		}

		.open:hover .truncate {
			text-decoration: underline;
		}

		.row.selected .name {
			background: color-mix(in oklch, var(--primary) 10%, var(--card));
			box-shadow: inset 3px 0 0 var(--primary);
		}

		.truncate {
			min-width: 0;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		.release {
			position: absolute;
			top: 0;
			bottom: 0;
			z-index: 2;
			border-left: 2px solid var(--c-amber);
			pointer-events: none;
		}

		.release span {
			position: absolute;
			top: 2px;
			left: 4px;
			font-size: calc(0.6875 * var(--timeline-unit));
			white-space: nowrap;
			color: var(--c-amber);
		}

		.bar {
			position: absolute;
			left: calc(var(--l) * var(--day-w));
			width: calc(var(--w) * var(--day-w));
			top: calc(0.375 * var(--timeline-unit));
			height: calc(1.25 * var(--timeline-unit));
			z-index: 1;
			display: flex;
			align-items: center;
			padding: 0 6px;
			overflow: hidden;
			border: 1px solid var(--c);
			border-radius: var(--radius-sm);
			background: color-mix(in oklch, var(--c) 28%, var(--card));
			color: var(--foreground);
			font-size: calc(0.6875 * var(--timeline-unit));
			white-space: nowrap;
			user-select: none;
		}

		.bar.done {
			opacity: 0.5;
		}

		/* 短いバーは余白で日付の幅より広がらないようにする（取っ手がバーの外側に来るように） */
		.bar.narrow {
			padding: 0;
		}

		.bar.narrow .bar-text {
			display: none;
		}

		.bar.open-start {
			border-left-style: dashed;
		}

		.bar.open-end {
			border-right-style: dashed;
		}

		.bar.clip-start {
			clip-path: polygon(6px 0, 100% 0, 100% 100%, 6px 100%, 0 50%);
		}

		.bar.clip-end {
			clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 50%, calc(100% - 6px) 100%, 0 100%);
		}

		.bar.bar:focus-visible {
			clip-path: none;
		}

		.bar.clip-start.clip-end {
			clip-path: polygon(
				6px 0,
				calc(100% - 6px) 0,
				100% 50%,
				calc(100% - 6px) 100%,
				6px 100%,
				0 50%
			);
		}

		.bar-text {
			overflow: hidden;
			text-overflow: ellipsis;
		}

		.bar.editable {
			cursor: grab;
			touch-action: none;
		}

		.bar.dragging {
			cursor: grabbing;
			box-shadow: 0 0 0 2px var(--ring-soft);
		}

		/*
		 * 伸縮の取っ手。バーの端から外側へ 10px、内側へ 4px を掴める範囲にする（1 日だけのバーや、週の表示の短いバーでも掴める）。
		 * 短いバー（.narrow）では内側に入れず、バーの中央を移動のために残す
		 */
		.handle {
			position: absolute;
			top: calc(0.375 * var(--timeline-unit));
			height: calc(1.25 * var(--timeline-unit));
			z-index: 2;
			width: 14px;
			cursor: ew-resize;
			touch-action: none;
		}

		.handle.start {
			transform: translateX(-10px);
		}

		.handle.end {
			transform: translateX(-4px);
		}

		.handle.narrow {
			width: 10px;
		}

		.handle.narrow.end {
			transform: none;
		}

		/* 取っ手の位置を示す線（バーの端のすぐ外側）。行にカーソルを合わせたときだけ出す */
		.handle::after {
			content: '';
			position: absolute;
			top: 3px;
			bottom: 3px;
			left: 6px;
			width: 3px;
			border-radius: 2px;
			background: var(--c);
			opacity: 0;
			transition: opacity 0.1s;
		}

		.handle.end::after {
			left: 5px;
		}

		.handle.narrow.end::after {
			left: 1px;
		}

		.row:hover .handle::after {
			opacity: 0.6;
		}

		.handle:hover::after {
			opacity: 1;
		}

		.drag-label {
			position: absolute;
			z-index: 4;
			transform: translateY(-100%);
			padding: 0 4px;
			border-radius: 3px;
			background: var(--foreground);
			color: var(--card);
			font-size: calc(0.6875 * var(--timeline-unit));
			white-space: nowrap;
			pointer-events: none;
		}
	}
</style>
