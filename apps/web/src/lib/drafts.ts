// 保存・送信していない入力のバックアップ。サーバーには置かず、ブラウザの localStorage に持つ。
// 次に同じ画面を開いたときに「復元する / 破棄する」を出すために使う。
// localStorage が使えない環境（プライベートモード・容量超過）でも例外を出さず、バックアップを取らないだけにする

/** バックアップの対象。同じブラウザを別のユーザーが使っても混ざらないよう、ユーザー ID でも分ける */
export type DraftTarget =
	| { kind: 'new'; userId: string; projectKey: string; parent: number | null }
	| { kind: 'edit' | 'comment'; userId: string; projectKey: string; number: number };
export type DraftValues = { title?: string; body: string };
/** 編集を始めたときのタイトル・本文（後から他の人が変えたかを見分けるため） */
export type DraftBase = { title: string; body: string };
export type Draft = DraftValues & { savedAt: number; base?: DraftBase };

/** これより古いバックアップは読むときに消す */
export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const WRITE_DELAY_MS = 1000;

export function draftKey(t: DraftTarget): string {
	const id = t.kind === 'new' ? (t.parent ?? 'top') : t.number;
	return `draft:${t.userId}:${t.projectKey}:${t.kind}:${id}`;
}

const defaultStorage = (): Storage => globalThis.localStorage;

function remove(key: string, storage: Storage) {
	try {
		storage.removeItem(key);
	} catch {
		// 消せなくても、読むときに期限切れとして扱われる
	}
}

export function readDraft(
	t: DraftTarget,
	{ storage, now = Date.now() }: { storage?: Storage; now?: number } = {}
): Draft | null {
	const key = draftKey(t);
	let raw: string | null;
	try {
		storage ??= defaultStorage();
		raw = storage.getItem(key);
	} catch {
		return null;
	}
	if (raw === null) return null;
	let draft: Draft | null = null;
	try {
		const v: unknown = JSON.parse(raw);
		if (isDraft(v)) draft = v;
	} catch {
		// 壊れた値は下で消す
	}
	if (!draft || now - draft.savedAt > DRAFT_TTL_MS) {
		remove(key, storage);
		return null;
	}
	return draft;
}

function isDraft(v: unknown): v is Draft {
	if (typeof v !== 'object' || v === null) return false;
	const d = v as Record<string, unknown>;
	return (
		typeof d.body === 'string' &&
		typeof d.savedAt === 'number' &&
		(d.title === undefined || typeof d.title === 'string')
	);
}

const same = (a: DraftValues, b: DraftValues) =>
	(a.title ?? '').trim() === (b.title ?? '').trim() && a.body.trim() === b.body.trim();

/** 開いたときの値（initial）と同じなら書かずに消す */
export function writeDraft(
	t: DraftTarget,
	values: DraftValues,
	initial: DraftValues,
	{ base, storage, now = Date.now() }: { base?: DraftBase; storage?: Storage; now?: number } = {}
): void {
	const key = draftKey(t);
	try {
		storage ??= defaultStorage();
		if (same(values, initial)) {
			storage.removeItem(key);
			return;
		}
		const draft: Draft = { ...values, savedAt: now, ...(base ? { base } : {}) };
		storage.setItem(key, JSON.stringify(draft));
	} catch {
		// 書けなければバックアップを取らないだけ
	}
}

export function clearDraft(t: DraftTarget, storage?: Storage): void {
	try {
		remove(draftKey(t), storage ?? defaultStorage());
	} catch {
		// localStorage が使えない
	}
}

export function isStale(d: Draft, current: DraftBase): boolean {
	return !!d.base && (d.base.title !== current.title || d.base.body !== current.body);
}

/**
 * 復元するタイトル・本文。下書きで変えていない項目（編集を始めたときの値のまま）は今の値にする。
 * 変えていない項目まで下書きの値に戻すと、その後にほかの人が変えた分を保存で元に戻してしまう
 */
export function restoredValues(d: Draft, current: DraftBase): DraftBase {
	const pick = (draft: string | undefined, base: string | undefined, now: string) =>
		draft === undefined || (d.base && draft === base) ? now : draft;
	return {
		title: pick(d.title, d.base?.title, current.title),
		body: pick(d.body, d.base?.body, current.body)
	};
}

/**
 * 入力のたびに呼ぶ書き込み。最後の入力から少し間をおいて書く。
 * 画面を離れるときは flush で待たずに書き、送信に成功したら cancel で捨てる（その後の flush では書かない）
 */
export function draftWriter(
	t: DraftTarget,
	{ delayMs = WRITE_DELAY_MS, storage }: { delayMs?: number; storage?: Storage } = {}
) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: [DraftValues, DraftValues, DraftBase | undefined] | undefined;

	function flush() {
		clearTimeout(timer);
		timer = undefined;
		if (!pending) return;
		const [values, initial, base] = pending;
		pending = undefined;
		writeDraft(t, values, initial, { base, storage });
	}

	return {
		schedule(values: DraftValues, initial: DraftValues, base?: DraftBase) {
			pending = [values, initial, base];
			clearTimeout(timer);
			timer = setTimeout(flush, delayMs);
		},
		flush,
		cancel() {
			clearTimeout(timer);
			timer = undefined;
			pending = undefined;
		}
	};
}

export type DraftWriter = ReturnType<typeof draftWriter>;
