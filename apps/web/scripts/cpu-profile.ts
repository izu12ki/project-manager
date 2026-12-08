// ローカルの wrangler dev（pnpm perf:server）で、リクエストごとの CPU 時間と D1 の往復回数を測る。
//
//   node scripts/cpu-profile.ts '/projects/ACME/__data.json?x-sveltekit-invalidated=111' '/_app/remote/<id>/getIssueDetail?payload=…'
//   node scripts/cpu-profile.ts --email admin@example.com --password '...' --self LOGIN '/admin/users/__data.json?x-sveltekit-invalidated=111'
//
// 画面の HTML は静的な枠で、開いたときに Worker に届くのは画面のデータ（`<画面のパス>/__data.json`）と
// 画面の関数（`/_app/remote/…`）のリクエスト。測る URL は、ブラウザの開発者ツールのネットワークの一覧からクエリ文字列ごと写す。
// 画面のパス（`/projects/ACME` など）をそのまま渡すと、Worker がデータの入っていない枠を返す処理を測ることになる。
// route は `/path`、`GET /path`、`LOGIN`（ログインそのもの）、`SAVE <key>/<番号>`（課題の保存。タイトルを毎回変え、
// 1 回ごとに番号を 1 つ進める）、`CREATE <key>`（起票。毎回 1 件増える）。--form 'assigneeIds=<id>&...' で SAVE・CREATE に項目を足せる。
// `CMD <id>/<名前>`（remote command。引数は --arg に JSON で渡す。id はビルドした client の JS
// （.svelte-kit/cloudflare/client/_app/immutable/）の中の `<id>/<名前>` の文字列から読む）。
// --arg の中の `{n}` は回の番号（0 から）、`{uuid}` は回ごとの UUID、`"{nums:K}"`（引用符ごと）は n 回目の
// [n*K+1, …, n*K+K] の配列に置き換える（書き込む command を、毎回別の課題・別の操作として呼ぶため）。
// 出力は route ごとの「CPU ms/回・D1 往復・ステータス」。
// --self / --incl で関数ごとの上位、--save <prefix> で .cpuprofile（Chrome DevTools の Performance で開ける）を書く。
//
// - CPU 時間は workerd の V8 インスペクタで取ったサンプルのうち、idle 以外の時間の合計を回数で割ったもの。
//   wrangler の 9230 番（プロキシ）は CDP の応答を返さないので、workerd 自身のインスペクタに繋ぐ（自動で探す。--inspector で指定も可）。
// - 応答は圧縮させない（accept-encoding: identity）。ローカルの workerd は gzip の圧縮を Worker の CPU 時間に含めるが、
//   本番ではエッジで圧縮されて CPU 時間に入らないため（2026-11 の計測: 課題一覧がローカルで 10.6ms → 7.9ms、本番は差なし）。
// - 本番の中央値はローカルの 0.5〜1.4 倍（CPU 時間の長いリクエストは 1〜1.4 倍。2026-11-28、同じデータで比較）。本番はばらつきが大きく、
//   1 割ほどは中央値の 1.5〜2 倍になる。無料プランの 10ms に余裕を持たせるならローカルで 5ms 以下が目安。
// - D1 の往復は wrangler dev の Local Explorer が記録するトレース（d1_* の span）を、route ごとに 1 回だけ実行して数える。
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { derivePasswordKey } from '../src/lib/password-key.ts';

const { values: opts, positionals: routes } = parseArgs({
	allowPositionals: true,
	options: {
		base: { type: 'string', default: 'http://localhost:4174' },
		inspector: { type: 'string' },
		email: { type: 'string', default: 'demo@example.com' },
		password: { type: 'string', default: 'pm-demo-2026' },
		warmup: { type: 'string', default: '5' },
		runs: { type: 'string', default: '40' },
		self: { type: 'boolean', default: false },
		incl: { type: 'boolean', default: false },
		save: { type: 'string' },
		form: { type: 'string', default: '' },
		arg: { type: 'string', default: 'null' }
	}
});
const base = opts.base;
const runs = Number(opts.runs);
const warmup = Number(opts.warmup);
const IDENTITY = { 'accept-encoding': 'identity' };

if (routes.length === 0) {
	console.error('usage: node scripts/cpu-profile.ts [options] <route...>');
	process.exit(1);
}

let passwordKey: string | undefined;
async function login(): Promise<string> {
	passwordKey ??= await derivePasswordKey(opts.email, opts.password);
	const res = await fetch(`${base}/login`, {
		method: 'POST',
		redirect: 'manual',
		headers: { origin: base, 'x-sveltekit-action': 'true', ...IDENTITY },
		body: new URLSearchParams({ email: opts.email, passwordKey: passwordKey! })
	});
	await res.arrayBuffer();
	const cookie = res.headers
		.getSetCookie()
		.map((c) => c.split(';')[0])
		.join('; ');
	if (!cookie) throw new Error(`login failed: HTTP ${res.status}`);
	return cookie;
}

/**
 * workerd のユーザー Worker のインスペクタを探す。--inspector-addr 付きで起動された workerd が開いているポートのうち、
 * /json に core:user が出るもの（wrangler のプロキシも同じ一覧を返すが、そちらの workerd には --inspector-addr が無い）
 */
async function findInspector(): Promise<string> {
	if (opts.inspector) return opts.inspector;
	const pids = execFileSync('pgrep', ['-f', 'workerd serve.*--inspector-addr'], {
		encoding: 'utf8'
	})
		.trim()
		.split('\n');
	for (const pid of pids) {
		let out: string;
		try {
			out = execFileSync('lsof', ['-nP', '-a', '-p', pid, '-iTCP', '-sTCP:LISTEN'], {
				encoding: 'utf8'
			});
		} catch {
			continue;
		}
		for (const m of out.matchAll(/:(\d+) \(LISTEN\)/g)) {
			const url = `http://127.0.0.1:${m[1]}`;
			try {
				const res = await fetch(`${url}/json`, { signal: AbortSignal.timeout(1000) });
				if ((await res.text()).includes('core:user')) return url;
			} catch {
				// インスペクタではないポート
			}
		}
	}
	throw new Error('workerd のインスペクタが見つかりません。pnpm perf:server を起動してください');
}

type CallFrame = { functionName: string; url: string; lineNumber: number };
type ProfileNode = { id: number; callFrame: CallFrame; children?: number[] };
type Profile = { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] };

async function connect(inspector: string, timeoutMs: number) {
	const targets: { webSocketDebuggerUrl?: string }[] = await (
		await fetch(`${inspector}/json`)
	).json();
	// 一覧には D1・R2 などの内部の Worker も並ぶ。アプリの Worker は core:user:<name>（miniflare の内部のものを除く）
	const target = targets.find((t) =>
		/\/core:user:(?!miniflare-)/.test(t.webSocketDebuggerUrl ?? '')
	);
	if (!target?.webSocketDebuggerUrl) throw new Error('inspector target not found');
	// workerd は Origin の無い接続を受け付けない
	const ws = new WebSocket(target.webSocketDebuggerUrl, {
		headers: { origin: 'https://devtools.devprod.cloudflare.dev' }
	} as unknown as string[]);
	await new Promise((resolve, reject) => {
		ws.onopen = resolve;
		ws.onerror = reject;
	});
	let id = 0;
	const pending = new Map<number, (result: unknown) => void>();
	ws.onmessage = (m) => {
		const d = JSON.parse(String(m.data));
		pending.get(d.id)?.(d.result);
		pending.delete(d.id);
	};
	// wrangler dev が Worker を読み込み直している最中は応答が来ないことがあるので、待ち続けずに失敗させる
	const send = <T>(method: string, params: object = {}) =>
		new Promise<T>((resolve, reject) => {
			const timer = setTimeout(
				() =>
					reject(
						new Error(`${method}: インスペクタから応答がありません。もう一度実行してください`)
					),
				timeoutMs
			);
			pending.set(++id, (r) => {
				clearTimeout(timer);
				resolve(r as T);
			});
			ws.send(JSON.stringify({ id, method, params }));
		});
	return { send, close: () => ws.close() };
}

function analyze(profile: Profile, n: number) {
	const nodes = new Map(profile.nodes.map((x) => [x.id, x]));
	const parent = new Map<number, number>();
	for (const x of profile.nodes) for (const c of x.children ?? []) parent.set(c, x.id);
	const label = (cf: CallFrame) =>
		`${cf.functionName || '(anonymous)'} ${cf.url.split('/').slice(-2).join('/')}:${cf.lineNumber + 1}`;
	const self = new Map<string, number>();
	const incl = new Map<string, number>();
	let busy = 0;
	for (let i = 0; i < profile.samples.length; i++) {
		const ms = (profile.timeDeltas[i + 1] ?? 0) / 1000;
		const node = nodes.get(profile.samples[i])!;
		if (node.callFrame.functionName === '(idle)') continue;
		busy += ms;
		const k = label(node.callFrame);
		self.set(k, (self.get(k) ?? 0) + ms);
		const seen = new Set<string>();
		for (let id: number | undefined = node.id; id !== undefined; id = parent.get(id)) {
			const key = label(nodes.get(id)!.callFrame);
			if (seen.has(key)) continue;
			seen.add(key);
			incl.set(key, (incl.get(key) ?? 0) + ms);
		}
	}
	const top = (m: Map<string, number>) =>
		[...m]
			.sort((a, b) => b[1] - a[1])
			.slice(0, 25)
			.map(([k, v]) => `  ${(v / n).toFixed(2).padStart(6)}ms  ${k}`)
			.join('\n');
	return { ms: busy / n, self: top(self), incl: top(incl) };
}

async function observability(path: 'clear' | 'query', body?: object) {
	const res = await fetch(`${base}/cdn-cgi/local/explorer/api/local/observability/${path}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: body ? JSON.stringify(body) : undefined
	});
	return res.json();
}

/** 1 回だけ実行して D1 の往復（d1_* の span）を数える */
async function countRoundTrips(request: () => Promise<number>): Promise<number> {
	await observability('clear');
	await request();
	await new Promise((r) => setTimeout(r, 300));
	const q = await observability('query', {
		sql: "SELECT count(*) FROM spans WHERE name LIKE 'd1_%'"
	});
	return Number(q.result.rows[0][0]);
}

const cookie = await login();
/**
 * wrangler dev の起動・読み込み直しの直後は、最初の接続に応答が来ないことがある。
 * 応答が来なければ繋ぎ直す（2 回目以降は応答する）
 */
async function connectProfiler() {
	for (let attempt = 1; ; attempt++) {
		const cdp = await connect(await findInspector(), 30_000);
		try {
			await Promise.race([
				cdp.send('Profiler.enable'),
				new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5_000))
			]);
			return cdp;
		} catch (e) {
			cdp.close();
			if (attempt === 3) throw e;
		}
	}
}

const cdp = await connectProfiler();
await cdp.send('Profiler.setSamplingInterval', { interval: 100 });

/** --form の項目。名前が Ids で終わるもの（assigneeIds など）は配列 */
function extraFields(): Record<string, string | string[]> {
	const out: Record<string, string | string[]> = {};
	for (const [k, v] of new URLSearchParams(opts.form)) {
		if (k.endsWith('Ids')) out[k] = [...((out[k] as string[] | undefined) ?? []), v];
		else out[k] = v;
	}
	return out;
}

/**
 * devalue.stringify と同じ形（値を平らな配列に並べ、参照を添字で書く）。SvelteKit の remote form の本文に使う。
 * 文字列・数値・配列・素のオブジェクトだけ扱う
 */
function devalueStringify(root: unknown): string {
	const values: unknown[] = [];
	const add = (v: unknown): number => {
		const i = values.length;
		values.push(null);
		if (Array.isArray(v)) values[i] = v.map(add);
		else if (v !== null && typeof v === 'object')
			values[i] = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, add(x)]));
		else values[i] = v;
		return i;
	};
	add(root);
	return JSON.stringify(values);
}

/** SvelteKit の remote form（application/x-sveltekit-formdata）の本文。ファイルなし */
function binaryForm(data: Record<string, unknown>): Uint8Array<ArrayBuffer> {
	const header = new TextEncoder().encode(devalueStringify([data, { remote_refreshes: [] }]));
	const body = new Uint8Array(1 + 4 + 2 + header.byteLength);
	const view = new DataView(body.buffer);
	view.setUint8(0, 0); // 形式の版
	view.setUint32(1, header.byteLength, true);
	view.setUint16(5, 0, true); // ファイルの位置の表の長さ
	body.set(header, 7);
	return body;
}

/**
 * 画面の関数の id（`/_app/remote/<id>/<名前>` の <id>）を、ビルドした client の JS から読む。
 * 画面はサーバーで描かない（静的な枠）ので、HTML には埋め込まれていない。id は kit がファイルのパスから作るハッシュだが、
 * 作り方は kit の内部なので計算せず、ブラウザが実際に呼ぶ JS の中の `<id>/<名前>` の文字列を探す。
 * pnpm perf:server は起動の前にここへビルドするので、動いているサーバーと同じ id になる
 */
function remoteId(name: string): string {
	const dir = fileURLToPath(
		new URL('../.svelte-kit/cloudflare/client/_app/immutable/', import.meta.url)
	);
	const pattern = new RegExp(`["'\`]([a-z0-9]+)/${name}["'\`]`);
	for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
		if (!file.endsWith('.js')) continue;
		const m = readFileSync(join(dir, file), 'utf8').match(pattern);
		if (m) return m[1];
	}
	throw new Error(
		`${dir} に ${name} の id が見つかりません。pnpm perf:server でビルドしてください`
	);
}

const results: { route: string; ms: number; trips: number; status: number }[] = [];
for (const route of routes) {
	const [method, path] = route.includes(' ') ? route.split(' ') : ['GET', route];
	let status = 0;
	let request = async () => {
		if (route === 'LOGIN') {
			await login();
			return (status = 303);
		}
		const res = await fetch(base + path, {
			method,
			redirect: 'manual',
			headers: { cookie, origin: base, ...IDENTITY }
		});
		await res.arrayBuffer();
		return (status = res.status);
	};
	if (method === 'SAVE') {
		const [key, first] = path.split('/');
		const id = remoteId('saveIssue');
		let n = 0;
		request = async () => {
			// 同じ課題を保存し続けると編集履歴が伸び、応答（取り直した履歴）が実際より重くなるので、1 回ごとに次の課題へ移る
			const number = Number(first) + n;
			const pagePath = `/projects/${key}/issues/${number}`;
			const data = { key, number, title: `計測用の保存 ${Date.now()}-${n++}`, ...extraFields() };
			const res = await fetch(`${base}/_app/remote/${id}/saveIssue`, {
				method: 'POST',
				headers: {
					cookie,
					origin: base,
					'content-type': 'application/x-sveltekit-formdata',
					'x-sveltekit-pathname': pagePath,
					'x-sveltekit-search': '',
					...IDENTITY
				},
				body: binaryForm(data)
			});
			const text = await res.text();
			if (!res.ok || text.includes('"issues"')) throw new Error(`${route}: ${res.status} ${text}`);
			return (status = res.status);
		};
	} else if (method === 'CMD') {
		// SvelteKit の command の本文（devalue の文字列を URL 向けの base64 にしたもの）
		let n = 0;
		const argOf = (i: number) =>
			opts.arg
				.replace(/"\{nums:(\d+)\}"/g, (_, k: string) =>
					JSON.stringify(Array.from({ length: Number(k) }, (_, j) => i * Number(k) + j + 1))
				)
				.replaceAll('{n}', String(i))
				.replaceAll('{uuid}', () => crypto.randomUUID());
		request = async () => {
			const payload = Buffer.from(devalueStringify(JSON.parse(argOf(n++)))).toString('base64url');
			const res = await fetch(`${base}/_app/remote/${path}`, {
				method: 'POST',
				headers: { cookie, origin: base, 'content-type': 'application/json', ...IDENTITY },
				body: JSON.stringify({ payload, refreshes: [] })
			});
			const text = await res.text();
			if (!res.ok || !text.includes('"type":"result"'))
				throw new Error(`${route}: ${res.status} ${text.slice(0, 300)}`);
			return (status = res.status);
		};
	} else if (method === 'CREATE') {
		let n = 0;
		request = async () => {
			const form = new URLSearchParams({
				title: `計測用の起票 ${n++}`,
				description: '',
				status: 'todo',
				priority: 'medium',
				typeId: '',
				startDate: '',
				dueDate: '',
				parentNumber: '',
				milestoneId: ''
			});
			for (const [k, v] of new URLSearchParams(opts.form)) form.append(k, v);
			const res = await fetch(`${base}/projects/${path}/issues/new`, {
				method: 'POST',
				redirect: 'manual',
				headers: { cookie, origin: base, 'x-sveltekit-action': 'true', ...IDENTITY },
				body: form
			});
			const text = await res.text();
			if (!text.includes('"type":"redirect"')) throw new Error(`${route}: ${res.status} ${text}`);
			return (status = res.status);
		};
	}
	for (let i = 0; i < warmup; i++) await request();
	await cdp.send('Profiler.start');
	for (let i = 0; i < runs; i++) await request();
	const { profile } = await cdp.send<{ profile: Profile }>('Profiler.stop');
	if (opts.save)
		writeFileSync(`${opts.save}-${results.length}.cpuprofile`, JSON.stringify(profile));
	const a = analyze(profile, runs);
	if (opts.self) console.log(`\n=== ${route} self\n${a.self}`);
	if (opts.incl) console.log(`\n=== ${route} inclusive\n${a.incl}`);
	const trips = await countRoundTrips(request);
	results.push({ route, ms: a.ms, trips, status });
}
cdp.close();

console.log('\n   CPU  D1 往復  status  route');
for (const r of results) {
	console.log(
		`${r.ms.toFixed(2).padStart(6)}ms  ${String(r.trips).padStart(6)}  ${String(r.status).padStart(6)}  ${r.route}`
	);
}
