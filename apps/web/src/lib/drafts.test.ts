import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	DRAFT_TTL_MS,
	clearDraft,
	draftKey,
	draftWriter,
	isStale,
	readDraft,
	restoredValues,
	writeDraft,
	type DraftTarget
} from './drafts';

/** テスト用のメモリの Storage（isolate: false なので globalThis の localStorage は差し替えない） */
function memoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		clear: () => map.clear(),
		getItem: (k) => map.get(k) ?? null,
		key: (i) => [...map.keys()][i] ?? null,
		removeItem: (k) => void map.delete(k),
		setItem: (k, v) => void map.set(k, String(v))
	};
}

/** どの操作でも例外を投げる Storage（プライベートモードや容量超過） */
const brokenStorage = {
	get length(): number {
		throw new Error('blocked');
	},
	clear() {
		throw new Error('blocked');
	},
	getItem() {
		throw new Error('blocked');
	},
	key() {
		throw new Error('blocked');
	},
	removeItem() {
		throw new Error('blocked');
	},
	setItem() {
		throw new Error('blocked');
	}
} as Storage;

const edit: DraftTarget = { kind: 'edit', userId: 'u1', projectKey: 'ACME', number: 3 };

describe('drafts', () => {
	let storage: Storage;
	beforeEach(() => {
		storage = memoryStorage();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('draftKey は種類・ユーザー・プロジェクト・課題（起票は親課題）ごとに分ける', () => {
		expect(draftKey({ kind: 'new', userId: 'u1', projectKey: 'ACME', parent: null })).toBe(
			'draft:u1:ACME:new:top'
		);
		expect(draftKey({ kind: 'new', userId: 'u1', projectKey: 'ACME', parent: 1 })).toBe(
			'draft:u1:ACME:new:1'
		);
		expect(draftKey(edit)).toBe('draft:u1:ACME:edit:3');
		expect(draftKey({ ...edit, kind: 'comment' })).toBe('draft:u1:ACME:comment:3');
		expect(draftKey({ ...edit, userId: 'u2' })).not.toBe(draftKey(edit));
	});

	it('書いたものを読める', () => {
		const base = { title: '元', body: '元の本文' };
		writeDraft(
			edit,
			{ title: 't', body: 'b' },
			{ title: '元', body: '元の本文' },
			{
				base,
				storage,
				now: 1000
			}
		);
		expect(readDraft(edit, { storage, now: 2000 })).toEqual({
			title: 't',
			body: 'b',
			savedAt: 1000,
			base
		});
	});

	it('開いたときの値と同じ（前後の空白を除く）なら書かずに消す', () => {
		writeDraft(edit, { title: 'x', body: 'y' }, { title: 'a', body: 'b' }, { storage, now: 1 });
		writeDraft(edit, { title: ' a ', body: 'b\n' }, { title: 'a', body: 'b' }, { storage, now: 2 });
		expect(readDraft(edit, { storage, now: 3 })).toBeNull();
		expect(storage.length).toBe(0);
	});

	it('起票で本文がテンプレートのまま・タイトルが空なら書かない', () => {
		const target: DraftTarget = { kind: 'new', userId: 'u1', projectKey: 'ACME', parent: null };
		writeDraft(
			target,
			{ title: '', body: 'テンプレ' },
			{ title: '', body: 'テンプレ' },
			{ storage }
		);
		expect(readDraft(target, { storage })).toBeNull();
	});

	it('30 日を過ぎたものは読むときに消す', () => {
		writeDraft(edit, { title: 't', body: 'b' }, { title: '', body: '' }, { storage, now: 0 });
		expect(readDraft(edit, { storage, now: DRAFT_TTL_MS })).not.toBeNull();
		expect(readDraft(edit, { storage, now: DRAFT_TTL_MS + 1 })).toBeNull();
		expect(storage.getItem(draftKey(edit))).toBeNull();
	});

	it('壊れた値は null にして消す', () => {
		storage.setItem(draftKey(edit), '{');
		expect(readDraft(edit, { storage })).toBeNull();
		expect(storage.getItem(draftKey(edit))).toBeNull();
		storage.setItem(draftKey(edit), JSON.stringify({ savedAt: 1, body: 3 }));
		expect(readDraft(edit, { storage })).toBeNull();
		expect(storage.getItem(draftKey(edit))).toBeNull();
	});

	it('localStorage が使えなくても例外を出さない', () => {
		expect(readDraft(edit, { storage: brokenStorage })).toBeNull();
		expect(() =>
			writeDraft(edit, { body: 'b' }, { body: '' }, { storage: brokenStorage })
		).not.toThrow();
		expect(() => clearDraft(edit, brokenStorage)).not.toThrow();
	});

	it('clearDraft で消える', () => {
		writeDraft(edit, { body: 'b' }, { body: '' }, { storage });
		clearDraft(edit, storage);
		expect(readDraft(edit, { storage })).toBeNull();
	});

	it('isStale は、base と今の値が違うときだけ true', () => {
		const current = { title: 'a', body: 'b' };
		expect(isStale({ body: 'x', savedAt: 0 }, current)).toBe(false);
		expect(isStale({ body: 'x', savedAt: 0, base: { title: 'a', body: 'b' } }, current)).toBe(
			false
		);
		expect(isStale({ body: 'x', savedAt: 0, base: { title: 'z', body: 'b' } }, current)).toBe(true);
		expect(isStale({ body: 'x', savedAt: 0, base: { title: 'a', body: 'z' } }, current)).toBe(true);
	});

	it('restoredValues は、下書きで変えていない項目を今の値にする（ほかの人の変更を戻さない）', () => {
		const current = { title: '今のタイトル', body: 'ほかの人の本文' };
		// タイトルだけ変えた下書き。本文は編集を始めたときのまま
		const d = {
			title: '下書きのタイトル',
			body: '元の本文',
			savedAt: 0,
			base: { title: '元', body: '元の本文' }
		};
		expect(restoredValues(d, current)).toEqual({
			title: '下書きのタイトル',
			body: 'ほかの人の本文'
		});
		// 本文だけ変えた下書き
		const e = {
			title: '元',
			body: '下書きの本文',
			savedAt: 0,
			base: { title: '元', body: '元の本文' }
		};
		expect(restoredValues(e, current)).toEqual({ title: '今のタイトル', body: '下書きの本文' });
		// base がない（古い形の）下書きはそのまま
		expect(restoredValues({ title: 't', body: 'b', savedAt: 0 }, current)).toEqual({
			title: 't',
			body: 'b'
		});
		// タイトルを持たない下書き
		expect(restoredValues({ body: 'b', savedAt: 0 }, current)).toEqual({
			title: '今のタイトル',
			body: 'b'
		});
	});

	it('draftWriter は 1000ms おいて、最後の値だけを書く', () => {
		vi.useFakeTimers();
		const w = draftWriter(edit, { storage });
		w.schedule({ title: 't', body: '1' }, { title: '', body: '' });
		expect(readDraft(edit, { storage })).toBeNull();
		vi.advanceTimersByTime(500);
		w.schedule({ title: 't', body: '2' }, { title: '', body: '' });
		vi.advanceTimersByTime(999);
		expect(readDraft(edit, { storage })).toBeNull();
		vi.advanceTimersByTime(1);
		expect(readDraft(edit, { storage })?.body).toBe('2');
	});

	it('flush は待たずに書く', () => {
		vi.useFakeTimers();
		const w = draftWriter(edit, { storage });
		w.schedule({ body: 'すぐ' }, { body: '' }, { title: 'a', body: 'b' });
		w.flush();
		expect(readDraft(edit, { storage })).toMatchObject({
			body: 'すぐ',
			base: { title: 'a', body: 'b' }
		});
	});

	it('cancel の後の flush は何も書かない（保存の後に画面を離れても戻ってこない）', () => {
		vi.useFakeTimers();
		const w = draftWriter(edit, { storage });
		w.schedule({ body: '保存した' }, { body: '' });
		w.cancel();
		clearDraft(edit, storage);
		w.flush();
		vi.advanceTimersByTime(2000);
		expect(readDraft(edit, { storage })).toBeNull();
	});
});
