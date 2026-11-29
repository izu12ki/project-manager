import { describe, expect, it } from 'vitest';
import {
	detailFilterCount,
	hasDueFilter,
	isDefaultListFilters,
	isYmd,
	parseListFilters,
	type FilterParamSet
} from './issue-filters';

// 2026-11-29 は日曜
const today = '2026-11-29';
const p = (s: string, set: FilterParamSet = 'page', t = today) =>
	parseListFilters(new URLSearchParams(s), t, set);

describe('parseListFilters', () => {
	it('既定は画面が完了以外、API がすべて', () => {
		expect(p('')).toEqual({ statuses: ['open'] });
		expect(p('', 'api')).toEqual({});
		expect(p('status=all')).toEqual({});
	});

	it('ステータスを正規化する', () => {
		expect(p('status=todo&status=in_progress').statuses).toEqual(['todo', 'in_progress']);
		expect(p('status=open&status=todo').statuses).toEqual(['open']);
		expect(p('status=open&status=done').statuses).toBeUndefined();
		expect(p('status=all&status=todo').statuses).toBeUndefined();
	});

	it('古い 1 つずつの URL も読める', () => {
		expect(
			p('assignee=u1&status=todo&milestone=none&type=t1&category=c1&priority=high&q=%20abc%20')
		).toEqual({
			statuses: ['todo'],
			assigneeIds: ['u1'],
			milestoneIds: ['none'],
			typeIds: ['t1'],
			categoryIds: ['c1'],
			priorities: ['high'],
			q: 'abc'
		});
		expect(p('dates=none').unscheduled).toBe(true);
	});

	it('繰り返しを配列にし、重複・空・不正な優先度・100 個を超えた分を捨てる', () => {
		expect(p('assignee=u1&assignee=none&assignee=u1&assignee=').assigneeIds).toEqual([
			'u1',
			'none'
		]);
		expect(p('priority=high&priority=bogus').priorities).toEqual(['high']);
		expect(p('priority=bogus')).toEqual({ statuses: ['open'] });
		const many = Array.from({ length: 101 }, (_, i) => `reporter=u${i}`).join('&');
		expect(p(many).reporterIds).toHaveLength(100);
		expect(p(`q=${'あ'.repeat(201)}`).q).toHaveLength(200);
	});

	it('API の名前で読む', () => {
		expect(p('assigneeId=u1&typeId=t1&categoryId=c1&milestoneId=m1&reporterId=u2', 'api')).toEqual({
			assigneeIds: ['u1'],
			typeIds: ['t1'],
			categoryIds: ['c1'],
			milestoneIds: ['m1'],
			reporterIds: ['u2']
		});
		expect(p('dates=none', 'api')).toEqual({});
		// 画面の名前は API では読まない
		expect(p('assignee=u1', 'api')).toEqual({});
	});

	it('期限切れは今日まで、未設定はそのまま', () => {
		expect(p('due=overdue').due).toEqual({ kind: 'overdue', to: '2026-11-29' });
		expect(p('due=none').due).toEqual({ kind: 'none' });
		expect(p('due=bogus').due).toBeUndefined();
	});

	it('週は月曜始まりで、年をまたげる', () => {
		expect(p('due=week').due).toEqual({ kind: 'week', from: '2026-11-23', to: '2026-11-29' });
		expect(p('due=week', 'page', '2026-11-30').due).toEqual({
			kind: 'week',
			from: '2026-11-30',
			to: '2026-12-06'
		});
		expect(p('due=week', 'page', '2026-12-31').due).toEqual({
			kind: 'week',
			from: '2026-12-28',
			to: '2027-01-03'
		});
	});

	it('月は末日まで', () => {
		expect(p('due=month', 'page', '2026-12-15').due).toEqual({
			kind: 'month',
			from: '2026-12-01',
			to: '2026-12-31'
		});
		expect(p('due=month', 'page', '2027-02-10').due).toEqual({
			kind: 'month',
			from: '2027-02-01',
			to: '2027-02-28'
		});
	});

	it('画面で「指定なし」（due が空）を選んだら、残っている日付は使わない', () => {
		// 「期間を指定」で日付を入れた後に「指定なし」を選ぶと、日付欄の値も一緒に送られてくる
		expect(p('due=&dueFrom=2026-01-01&dueTo=').due).toBeUndefined();
		// API は due を省いて日付だけを付けられる（空の due も省いたのと同じ）
		expect(p('due=&dueFrom=2026-01-01', 'api').due).toEqual({ kind: 'range', from: '2026-01-01' });
	});

	it('range は日付がなくても残る。不正な日付は捨て、日付だけなら range', () => {
		expect(p('due=range').due).toEqual({ kind: 'range' });
		expect(p('due=range&dueFrom=2026-11-01&dueTo=').due).toEqual({
			kind: 'range',
			from: '2026-11-01'
		});
		expect(p('due=range&dueFrom=2026-13-01&dueTo=2026-11-30').due).toEqual({
			kind: 'range',
			to: '2026-11-30'
		});
		expect(p('dueTo=2026-11-30', 'api').due).toEqual({ kind: 'range', to: '2026-11-30' });
		expect(p('due=week&dueFrom=2026-01-01').due).toEqual({
			kind: 'week',
			from: '2026-11-23',
			to: '2026-11-29'
		});
	});
});

describe('isYmd', () => {
	it('実在の日付だけ', () => {
		expect(isYmd('2026-02-28')).toBe(true);
		expect(isYmd('2028-02-29')).toBe(true);
		expect(isYmd('2026-02-30')).toBe(false);
		expect(isYmd('2026-2-1')).toBe(false);
		expect(isYmd('')).toBe(false);
	});
});

describe('isDefaultListFilters / detailFilterCount', () => {
	it('既定かどうかと、詳細な条件の数', () => {
		expect(isDefaultListFilters({ statuses: ['open'] })).toBe(true);
		expect(isDefaultListFilters({})).toBe(false);
		expect(isDefaultListFilters({ statuses: ['open'], q: 'x' })).toBe(false);
		expect(detailFilterCount({ reporterIds: ['u1'], due: { kind: 'none' } })).toBe(2);
		expect(detailFilterCount({ assigneeIds: ['u1'] })).toBe(0);
	});

	it('日付のない「期間を指定」は絞り込みに数えない', () => {
		expect(isDefaultListFilters({ statuses: ['open'], due: { kind: 'range' } })).toBe(true);
		expect(
			isDefaultListFilters({ statuses: ['open'], due: { kind: 'range', to: '2026-11-30' } })
		).toBe(false);
		expect(detailFilterCount({ due: { kind: 'range' } })).toBe(0);
		expect(detailFilterCount({ due: { kind: 'range', from: '2026-11-01' } })).toBe(1);
		expect(hasDueFilter({ kind: 'range' })).toBe(false);
		expect(hasDueFilter({ kind: 'none' })).toBe(true);
		expect(hasDueFilter(undefined)).toBe(false);
	});
});
