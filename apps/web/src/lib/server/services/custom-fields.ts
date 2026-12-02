// カスタム属性（Backlog の「カスタム属性」）の定義の管理。値は課題の custom_values に入る（値の決まりは #lib/custom-fields.ts）
import { and, asc, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import * as v from 'valibot';
import {
	CUSTOM_FIELD_TYPES,
	MAX_CUSTOM_FIELDS,
	MAX_CUSTOM_FIELD_ITEMS,
	hasItems,
	isReservedFieldName,
	type CustomFieldDef,
	type CustomFieldItem
} from '#lib/custom-fields.ts';
import { authorize } from '../authz';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { customField } from '../db/schema';
import { AppError } from '../errors';
import { parse } from '../validation';
import { listIssueTypesOf } from './issue-fields';
import { byProjectId, type ProjectCond } from './project-access';
import { assertWritable, requireProject } from './projects';

export type CustomFieldRow = typeof customField.$inferSelect;

/** 設定の順（position、同じなら作った順）。単独の問い合わせと画面ごとの batch の両方で使う */
export function customFieldsQuery(db: DB, of: ProjectCond) {
	return db
		.select()
		.from(customField)
		.where(of(customField.projectId))
		.orderBy(asc(customField.position), asc(customField.createdAt), asc(customField.id));
}

export function toCustomFieldDef(row: CustomFieldRow): CustomFieldDef {
	return {
		id: row.id,
		name: row.name,
		type: row.type,
		description: row.description,
		required: row.required,
		issueTypeIds: row.issueTypeIds,
		items: row.items
	};
}

export async function listCustomFields(ctx: AppContext, key: string): Promise<CustomFieldDef[]> {
	const p = await requireProject(ctx, key);
	const rows = await customFieldsQuery(ctx.db, byProjectId(p.id));
	return rows.map(toCustomFieldDef);
}

const invalid = (field: string, message: string) =>
	new AppError('validation', message, { [field]: [message] });

const CommonInput = {
	name: v.pipe(
		v.string(),
		v.trim(),
		v.minLength(1, '属性名を入力してください'),
		v.maxLength(50, '属性名は50文字以内で入力してください')
	),
	description: v.optional(
		v.pipe(v.string(), v.maxLength(200, '説明は200文字以内で入力してください')),
		''
	),
	// 画面のチェックボックスは 'on'、API は boolean。送られなければ false
	required: v.optional(
		v.pipe(
			v.union([v.boolean(), v.literal('on')]),
			v.transform((b) => b === true || b === 'on')
		),
		false
	),
	issueTypeIds: v.optional(v.array(v.string()), []),
	items: v.optional(
		v.array(v.object({ id: v.optional(v.string()), name: v.pipe(v.string(), v.trim()) })),
		[]
	)
};
const CreateInput = v.object({
	...CommonInput,
	type: v.picklist(CUSTOM_FIELD_TYPES, '形式を選択してください')
});
// type は受け取っても使わない（形式は作った後に変えられない）
const UpdateInput = v.object(CommonInput);

/** 選択肢の決まりを確かめる。送られた id は現在の選択肢のものだけ残し、それ以外は新しい選択肢にする */
function normalizeItems(
	type: CustomFieldDef['type'],
	given: { id?: string; name: string }[],
	current: CustomFieldItem[]
): CustomFieldItem[] {
	if (!hasItems(type)) return [];
	if (given.length === 0) throw invalid('items', '選択肢を1つ以上入力してください');
	if (given.length > MAX_CUSTOM_FIELD_ITEMS) throw invalid('items', '選択肢は100個までです');
	const known = new Set(current.map((it) => it.id));
	const used = new Set<string>();
	const names = new Set<string>();
	return given.map((it) => {
		if (it.name === '') throw invalid('items', '選択肢の名前を入力してください');
		if (it.name.length > 50) throw invalid('items', '選択肢の名前は50文字以内で入力してください');
		if (it.name.includes(',')) throw invalid('items', '選択肢の名前に「,」は使えません');
		if (names.has(it.name)) throw invalid('items', '選択肢の名前が重複しています');
		names.add(it.name);
		// 同じ id が 2 回来たら 2 つ目は新しい選択肢にする
		const keep = it.id !== undefined && known.has(it.id) && !used.has(it.id);
		const id = keep ? it.id! : uuidv7();
		used.add(id);
		return { id, name: it.name };
	});
}

/** 出す種別がこのプロジェクトのものか確かめ、重複を除く */
async function checkIssueTypeIds(db: DB, projectId: string, ids: string[]): Promise<string[]> {
	const unique = [...new Set(ids)];
	if (unique.length === 0) return [];
	const types = new Set((await listIssueTypesOf(db, projectId)).map((t) => t.id));
	if (unique.some((id) => !types.has(id))) {
		throw invalid('issueTypeIds', '課題種別が見つかりません');
	}
	return unique;
}

function duplicateName(): AppError {
	return new AppError('conflict', '同じ名前のカスタム属性が既にあります', {
		name: ['同じ名前のカスタム属性が既にあります']
	});
}

function assertName(name: string) {
	if (isReservedFieldName(name))
		throw invalid('name', 'この名前は CSV の列名と同じなので使えません');
}

/** 一意索引の衝突（同時に同じ名前を作った）も名前の重複として返す */
async function writing<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (e) {
		if (
			/UNIQUE constraint failed|custom_field_project_name_uq/i.test(
				String(e) + String((e as Error)?.cause)
			)
		) {
			throw duplicateName();
		}
		throw e;
	}
}

export async function createCustomField(
	ctx: AppContext,
	key: string,
	input: unknown
): Promise<void> {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	assertWritable(p);
	const data = parse(CreateInput, input);
	assertName(data.name);
	const items = normalizeItems(data.type, data.items, []);
	const issueTypeIds = await checkIssueTypeIds(ctx.db, p.id, data.issueTypeIds);
	// 上限と名前の重複は 1 回の読み取りで確かめる
	const existing = await ctx.db
		.select({ name: customField.name, position: customField.position })
		.from(customField)
		.where(eq(customField.projectId, p.id));
	if (existing.length >= MAX_CUSTOM_FIELDS) {
		throw new AppError('validation', 'カスタム属性は1つのプロジェクトに30個までです');
	}
	if (existing.some((r) => r.name === data.name)) throw duplicateName();
	await writing(() =>
		ctx.db.insert(customField).values({
			id: uuidv7(),
			projectId: p.id,
			name: data.name,
			type: data.type,
			description: data.description,
			required: data.required,
			issueTypeIds,
			items,
			position: Math.max(-1, ...existing.map((r) => r.position)) + 1
		})
	);
}

async function requireCustomField(db: DB, projectId: string, id: string): Promise<CustomFieldRow> {
	const [row] = await db
		.select()
		.from(customField)
		.where(and(eq(customField.projectId, projectId), eq(customField.id, id)));
	if (!row) throw new AppError('not_found', 'カスタム属性が見つかりません');
	return row;
}

export async function updateCustomField(
	ctx: AppContext,
	key: string,
	id: string,
	input: unknown
): Promise<void> {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	assertWritable(p);
	const cur = await requireCustomField(ctx.db, p.id, id);
	const data = parse(UpdateInput, input);
	assertName(data.name);
	const items = normalizeItems(cur.type, data.items, cur.items);
	const issueTypeIds = await checkIssueTypeIds(ctx.db, p.id, data.issueTypeIds);
	if (data.name !== cur.name) {
		const names = await ctx.db
			.select({ id: customField.id, name: customField.name })
			.from(customField)
			.where(eq(customField.projectId, p.id));
		if (names.some((r) => r.id !== id && r.name === data.name)) throw duplicateName();
	}
	await writing(() =>
		ctx.db
			.update(customField)
			.set({
				name: data.name,
				description: data.description,
				required: data.required,
				issueTypeIds,
				items
			})
			.where(eq(customField.id, id))
	);
}

/** 課題の custom_values は書き換えない（表示では、属性がないキーは落とす） */
export async function deleteCustomField(ctx: AppContext, key: string, id: string): Promise<void> {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	assertWritable(p);
	await requireCustomField(ctx.db, p.id, id);
	await ctx.db
		.delete(customField)
		.where(and(eq(customField.projectId, p.id), eq(customField.id, id)));
}

/** 表示順を 1 つ前（-1）か後ろ（+1）の属性と入れ替える */
export async function moveCustomField(
	ctx: AppContext,
	key: string,
	id: string,
	dir: -1 | 1
): Promise<void> {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	assertWritable(p);
	const rows = await customFieldsQuery(ctx.db, byProjectId(p.id));
	const ids = rows.map((r) => r.id);
	const i = ids.indexOf(id);
	if (i === -1) throw new AppError('not_found', 'カスタム属性が見つかりません');
	const j = i + dir;
	if (j < 0 || j >= ids.length) return;
	[ids[i], ids[j]] = [ids[j], ids[i]];
	const [first, ...rest] = ids.map((fid, pos) =>
		ctx.db.update(customField).set({ position: pos }).where(eq(customField.id, fid))
	);
	await ctx.db.batch([first, ...rest]);
}
