// D1 のマイグレーションの適用と SQL の実行を、cf でローカル（--local）か Cloudflare（--remote）の D1 に対して行う。
// cf の D1 のコマンドは DB を UUID の ID でしか指せない（名前は受け付けない）ので、ID をここで決めて渡す。
// ローカルは cloudflare.config.ts の LOCAL_D1_ID、Cloudflare は cloudflare.config.ts の DB の名前で D1 の一覧から探す。
//
//   node scripts/d1.ts migrate --local [--persist-to <dir>]    # .d1-migrations/ を適用する（先に pnpm db:sync）
//   node scripts/d1.ts migrate --remote
//   node scripts/d1.ts sql --local [--persist-to <dir>] "<SQL>" # 1 文を流し、結果の行を JSON の配列で出す
//   node scripts/d1.ts sql --remote "<SQL>"
//   node scripts/d1.ts file --local [--persist-to <dir>] <file.sql> # SQL のファイルを流す（ローカルだけ。計測用のデータの投入）
//
// --persist-to の既定は .cloudflare/state（vite dev と同じ）。E2E・計測は vite.config.ts の localState と同じ場所を渡す。
// --mode を付けると、そのモードの設定の DB の名前で探す（既定は production。scripts/free-plan-check.sh は free-check）
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import config, { LOCAL_D1_ID } from '../cloudflare.config.ts';

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: {
		local: { type: 'boolean', default: false },
		remote: { type: 'boolean', default: false },
		'persist-to': { type: 'string' },
		mode: { type: 'string', default: 'production' }
	}
});
const [command, arg] = positionals;
if (values.local === values.remote)
	throw new Error('--local か --remote のどちらかを指定してください');

const cf = (args: string[], stdio: 'inherit' | 'pipe' = 'pipe') =>
	execFileSync('pnpm', ['exec', 'cf', ...args], {
		encoding: 'utf8',
		stdio: ['inherit', stdio, 'inherit'],
		env: { ...process.env, CF_SEND_TELEMETRY: 'false' }
	});

/** Cloudflare の D1 の ID。--mode の設定の DB の名前で探す */
function remoteId(): string {
	const db = config({ mode: values.mode, isPreview: false }).worker.env.DB;
	const name = db.name;
	if (!name) throw new Error('cloudflare.config.ts の DB に名前がありません');
	const list: { uuid: string; name: string }[] = JSON.parse(
		cf(['d1', 'list', '--name', name, '--fields', 'uuid', 'name'])
	);
	const found = list.find((d) => d.name === name);
	if (!found) throw new Error(`D1 の ${name} が見つかりません（cf d1 create ${name} で作る）`);
	return found.uuid;
}

/**
 * ローカルの D1 の SQLite のファイル。cf d1 raw は SQL を引数で受け取るので、大きなファイルは渡せない。
 * サーバーを止めてから使う（動いている workerd と同時に書き込まない）
 */
function localSqlite(): string {
	const dir = path.join(
		values['persist-to'] ?? '.cloudflare/state',
		'v3/d1/miniflare-D1DatabaseObject'
	);
	const files = readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
	if (files.length !== 1)
		throw new Error(`${dir} に D1 のファイルが 1 つではありません: ${files.join(', ')}`);
	return path.join(dir, files[0]);
}

const target = values.local
	? [
			LOCAL_D1_ID,
			'--local',
			...(values['persist-to'] ? ['--persist-to', values['persist-to']] : [])
		]
	: [remoteId()];

if (command === 'migrate') {
	cf(['d1', 'migrations', 'apply', ...target, '--dir', '.d1-migrations'], 'inherit');
} else if (command === 'file' && arg && values.local) {
	const db = new DatabaseSync(localSqlite());
	db.exec(readFileSync(arg, 'utf8'));
	db.close();
} else if (command === 'sql' && arg) {
	// raw は列名と行の配列で返すので、行ごとのオブジェクトにする（文が複数なら最後の文の結果）
	const out: { results: { columns: string[]; rows: unknown[][] } }[] = JSON.parse(
		cf(['d1', 'raw', ...target, '--sql', arg])
	);
	const { columns, rows } = out.at(-1)!.results;
	console.log(
		JSON.stringify(rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))))
	);
} else {
	throw new Error(
		'使い方: node scripts/d1.ts migrate|sql|file --local|--remote [--persist-to <dir>] [--mode <mode>] ["<SQL>" | <file>]'
	);
}
