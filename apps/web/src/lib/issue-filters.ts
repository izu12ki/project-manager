// 課題一覧（画面）と API の一覧の絞り込みを URL から読む。サーバーと画面の両方で使う
import { DONE_STATUS, PRIORITIES, type Priority } from './labels';
import { addDays, mondayOf } from './timeline';

/** 1 つの項目に指定できる値の数。画面は超えた分を捨て、API は 400 にする */
export const FILTER_VALUES_MAX = 100;

export const DUE_KINDS = ['overdue', 'week', 'month', 'range', 'none'] as const;
export type DueKind = (typeof DUE_KINDS)[number];

/**
 * 期限日の絞り込み。from・to は 'YYYY-MM-DD'（両端を含む）。
 * overdue は to = 今日（完了以外に限るのは SQL の側）、week・month は今日（JST）から決めた範囲、
 * range は指定された側だけ（どちらもなければ絞らないが、画面が「期間を指定」のままでいられるよう kind は残す）、
 * none は期限なし
 */
export interface DueFilter {
	kind: DueKind;
	from?: string;
	to?: string;
}

/**
 * 課題一覧と API の一覧の絞り込み。同じ項目の中は OR、項目どうしは AND。
 * 空の項目は持たない（undefined）。種別・担当者・カテゴリー・マイルストーンの 'none' は未設定・未割当
 */
export interface ListFilters {
	/** undefined はすべて。'open' は完了以外で、正規化した後は単独でだけ現れる */
	statuses?: string[];
	/** true なら開始日・期限のどちらもない課題だけ（タイムラインの「未設定の課題を一覧で見る」から来る） */
	unscheduled?: boolean;
	typeIds?: string[];
	assigneeIds?: string[];
	priorities?: Priority[];
	categoryIds?: string[];
	milestoneIds?: string[];
	reporterIds?: string[];
	due?: DueFilter;
	/** タイトル・本文・コメントの部分一致か番号の一致 */
	q?: string;
}

export type FilterParamSet = 'page' | 'api';

type ListField = 'typeIds' | 'assigneeIds' | 'categoryIds' | 'milestoneIds' | 'reporterIds';

/** 複数の値を取る項目の URL の名前。画面は短い名前、API は ID の名前 */
export const FILTER_PARAMS: Record<FilterParamSet, Record<ListField, string>> = {
	page: {
		typeIds: 'type',
		assigneeIds: 'assignee',
		categoryIds: 'category',
		milestoneIds: 'milestone',
		reporterIds: 'reporter'
	},
	api: {
		typeIds: 'typeId',
		assigneeIds: 'assigneeId',
		categoryIds: 'categoryId',
		milestoneIds: 'milestoneId',
		reporterIds: 'reporterId'
	}
};

const Q_MAX = 200;

/** 出てきた順で重複と空を除き、FILTER_VALUES_MAX 個までにする */
function values(q: URLSearchParams, name: string): string[] {
	return [...new Set(q.getAll(name).filter(Boolean))].slice(0, FILTER_VALUES_MAX);
}

/**
 * ステータスの値を正規化する。'all' があれば絞らない。'open'（完了以外）は個々の完了以外のステータスを含むので、
 * 'open' があれば 完了もあるときはすべて、なければ ['open'] だけにする。何もなければ undefined
 */
export function normalizeStatuses(statuses: string[]): string[] | undefined {
	if (statuses.length === 0 || statuses.includes('all')) return undefined;
	if (statuses.includes('open')) return statuses.includes(DONE_STATUS) ? undefined : ['open'];
	return statuses;
}

/** 'YYYY-MM-DD' の形で、実在する日付か */
export function isYmd(s: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
	const t = Date.parse(s);
	return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/**
 * 期限日の絞り込み。日付だけ（due なし）は range として扱う。ただし画面は期限日の選択を必ず送るので、
 * 画面の due が空（「指定なし」）なら、残って送られてきた日付欄の値は使わない
 */
function dueFilter(q: URLSearchParams, today: string, set: FilterParamSet): DueFilter | undefined {
	const due = q.get('due');
	const dates = !!(q.get('dueFrom') || q.get('dueTo'));
	const kind = set === 'page' && due !== null ? due : due || (dates ? 'range' : '');
	switch (kind) {
		case 'overdue':
			return { kind, to: today };
		case 'week': {
			const from = mondayOf(today);
			return { kind, from, to: addDays(from, 6) };
		}
		case 'month': {
			const from = `${today.slice(0, 8)}01`;
			const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
			// 翌月 1 日の前日
			const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
			return { kind, from, to: addDays(next, -1) };
		}
		case 'range': {
			const from = q.get('dueFrom') ?? '';
			const to = q.get('dueTo') ?? '';
			return {
				kind,
				...(isYmd(from) ? { from } : {}),
				...(isYmd(to) ? { to } : {})
			};
		}
		case 'none':
			return { kind };
		default:
			return undefined;
	}
}

/**
 * URL の絞り込みを読む。不正な値は捨てる（API は先に parseApiListFilters で 400 にする）。
 * ステータスの既定は、画面が完了以外（status=all ですべて）、API がすべて。today は 'YYYY-MM-DD'（JST）
 */
export function parseListFilters(
	q: URLSearchParams,
	today: string,
	set: FilterParamSet
): ListFilters {
	const f: ListFilters = {};
	const statusValues = values(q, 'status');
	const statuses =
		set === 'page' && statusValues.length === 0 ? ['open'] : normalizeStatuses(statusValues);
	if (statuses) f.statuses = statuses;
	if (set === 'page' && q.get('dates') === 'none') f.unscheduled = true;
	for (const [field, name] of Object.entries(FILTER_PARAMS[set]) as [ListField, string][]) {
		const v = values(q, name);
		if (v.length > 0) f[field] = v;
	}
	const priorities = values(q, 'priority').filter((v): v is Priority =>
		PRIORITIES.includes(v as Priority)
	);
	if (priorities.length > 0) f.priorities = priorities;
	const due = dueFilter(q, today, set);
	if (due) f.due = due;
	const kw = q.get('q')?.trim().slice(0, Q_MAX);
	if (kw) f.q = kw;
	return f;
}

/**
 * 期限日で実際に絞るか。「期間を指定」を選んだだけで日付がまだないときは絞らない
 * （画面が「期間を指定」のままでいられるよう、kind は ListFilters に残している）
 */
export function hasDueFilter(due: DueFilter | undefined): boolean {
	return !!due && (due.kind !== 'range' || !!due.from || !!due.to);
}

/**
 * ステータスのほかに絞る条件がないか。keep はほかに条件として数えないキー。
 * 値のない項目（undefined・false）と、日付のない「期間を指定」は条件に数えない
 */
export function onlyKeys(f: ListFilters, keep: (keyof ListFilters)[]): boolean {
	return Object.entries(f).every(
		([k, v]) =>
			keep.includes(k as keyof ListFilters) ||
			v === undefined ||
			v === false ||
			(k === 'due' && !hasDueFilter(v as DueFilter))
	);
}

/** 一覧を開いたときの絞り込み（完了以外だけ）か */
export function isDefaultListFilters(f: ListFilters): boolean {
	return f.statuses?.length === 1 && f.statuses[0] === 'open' && onlyKeys(f, ['statuses']);
}

/** 「詳細な条件」（登録者・期限日）で絞っている数 */
export function detailFilterCount(f: ListFilters): number {
	return (f.reporterIds?.length ? 1 : 0) + (hasDueFilter(f.due) ? 1 : 0);
}
