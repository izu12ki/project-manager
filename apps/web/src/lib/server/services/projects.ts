import { and, asc, eq, isNull, not, sql, type SQL } from 'drizzle-orm';
import { cachedRead } from '../db/cached-read';
import { inList } from '../db/limits';
import { union } from 'drizzle-orm/sqlite-core';
import { uuidv7 } from 'uuidv7';
import * as v from 'valibot';
import { authorize } from '../authz';
import type { AppContext } from '../context';
import type { DB } from '../db';
import { COLORS } from '#lib/labels.ts';
import { PROJECT_KEY_PATTERN, PROJECT_KEY_RULE } from '#lib/project-key.ts';
import { project, projectMember, user } from '../db/schema';
import { AppError } from '../errors';
import { parse } from '../validation';
import { defaultFieldInserts } from './issue-fields';
import { byProjectId, type ProjectCond } from './project-access';
import { teamPathExists } from './team-path';

export type ProjectRow = typeof project.$inferSelect;

const KeySchema = v.pipe(
	v.string(),
	v.trim(),
	v.toUpperCase(),
	v.regex(new RegExp(`^${PROJECT_KEY_PATTERN}$`), `キーは${PROJECT_KEY_RULE}で入力してください`)
);
const ProjectNameSchema = v.pipe(
	v.string(),
	v.trim(),
	v.minLength(1, 'プロジェクト名を入力してください'),
	v.maxLength(100, 'プロジェクト名は100文字以内で入力してください')
);
const DescriptionSchema = v.optional(v.pipe(v.string(), v.maxLength(10_000)), '');
/** 絵文字 1 つや 2 文字程度の略称を想定。空はキーの頭文字 */
const IconSchema = v.optional(
	v.pipe(
		v.string(),
		v.trim(),
		v.check(
			(s) => Array.from(new Intl.Segmenter().segment(s)).length <= 2,
			'アイコンは2文字以内で入力してください'
		)
	),
	''
);
/** '' は自動 */
const ColorSchema = v.optional(
	v.union([v.literal(''), v.picklist(COLORS)], '色を選択してください'),
	''
);

/**
 * 見られるプロジェクト（名前順）。全画面のレイアウトで引くので、同時の読み取りとまとめて送る（ctx.readBatch）。
 * 同じリクエストで何度呼んでも、閲覧なら DB に送るのは 1 回（db/read-batch.ts）
 */
// どの画面でもレイアウトが呼ぶので、組み立てを使い回す（db/cached-read.ts）
const allProjects = cachedRead([], (db) => db.select().from(project).orderBy(asc(project.name)));
const joinedProjects = cachedRead(['actorId'], (db, p) =>
	db
		.select({ project })
		.from(project)
		.innerJoin(projectMember, eq(projectMember.projectId, project.id))
		.where(eq(projectMember.userId, p.actorId))
		.orderBy(asc(project.name))
);

export async function listProjects(ctx: AppContext): Promise<ProjectRow[]> {
	if (ctx.actor.role === 'admin') {
		const [rows] = await ctx.readBatch([allProjects(ctx.db, {})]);
		return rows;
	}
	const [rows] = await ctx.readBatch([joinedProjects(ctx.db, { actorId: ctx.actor.id })]);
	return rows.map((r) => r.project);
}

/**
 * 見られるプロジェクトのキー。本文の課題キー（PROJ-12）をリンクにするときに使う。
 * 課題の詳細と同じ読み取りの batch に入るよう、呼び出し側は詳細の読み取りと同時に呼ぶ。
 * 画面の描画中なら、レイアウトが引いた一覧（listProjects）の結果を使い、DB には送らない（db/read-batch.ts）
 */
export async function visibleProjectKeys(ctx: AppContext): Promise<Set<string>> {
	return new Set((await listProjects(ctx)).map((p) => p.key));
}

export function requireProject(ctx: AppContext, key: string): Promise<ProjectRow> {
	const memoKey = projectMemoKey(key);
	const hit = ctx.memo?.get(memoKey) as Promise<ProjectRow> | undefined;
	if (hit) return hit;
	const p = fetchProject(ctx, eq(project.key, key));
	ctx.memo?.set(memoKey, p);
	return p;
}

/** requireProject を ID で引く版。キーを変えても変わらない参照（添付など）から引くときに使う */
export function requireProjectById(ctx: AppContext, id: string): Promise<ProjectRow> {
	return fetchProject(ctx, eq(project.id, id));
}

async function fetchProject(ctx: AppContext, where: SQL): Promise<ProjectRow> {
	const [row] = await ctx.db
		.select({ project, memberId: projectMember.userId })
		.from(project)
		.leftJoin(
			projectMember,
			and(eq(projectMember.projectId, project.id), eq(projectMember.userId, ctx.actor.id))
		)
		.where(where);
	if (!row || (ctx.actor.role !== 'admin' && !row.memberId)) {
		throw new AppError('not_found', 'プロジェクトが見つかりません');
	}
	return row.project;
}

const projectMemoKey = (key: string) => `project:${key}`;

/** プロジェクト行を変更したら、同じリクエスト内の後続の読み取りが古い行を返さないよう破棄する。 */
export function forgetProject(ctx: AppContext, key: string): void {
	ctx.memo?.delete(projectMemoKey(key));
}

export function assertWritable(p: ProjectRow): void {
	if (p.archivedAt) throw new AppError('conflict', 'アーカイブ済みのプロジェクトは変更できません');
}

export async function createProject(ctx: AppContext, input: unknown): Promise<{ key: string }> {
	authorize(ctx.actor, 'project:manage');
	const data = parse(
		v.object({ key: KeySchema, name: ProjectNameSchema, description: DescriptionSchema }),
		input
	);
	const [dup] = await ctx.db
		.select({ id: project.id })
		.from(project)
		.where(eq(project.key, data.key));
	if (dup) throw keyTaken();
	const id = uuidv7();
	await ctx.db.batch([
		ctx.db.insert(project).values({ id, ...data }),
		...defaultFieldInserts(ctx.db, id)
	]);
	return { key: data.key };
}

const keyTaken = () =>
	new AppError('conflict', 'このキーは既に使われています', {
		key: ['このキーは既に使われています']
	});

/** キーを変えると URL と課題キー（ACME-12 など）が変わる。変更後のキーを返す */
export async function updateProject(
	ctx: AppContext,
	key: string,
	input: unknown
): Promise<{ key: string }> {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	const data = parse(
		v.object({
			key: v.optional(KeySchema),
			name: ProjectNameSchema,
			description: DescriptionSchema,
			icon: IconSchema,
			color: ColorSchema
		}),
		input
	);
	const newKey = data.key ?? p.key;
	if (newKey !== p.key) {
		const [dup] = await ctx.db
			.select({ id: project.id })
			.from(project)
			.where(eq(project.key, newKey));
		if (dup) throw keyTaken();
	}
	await ctx.db
		.update(project)
		.set({
			key: newKey,
			name: data.name,
			description: data.description,
			icon: data.icon || null,
			color: data.color || null
		})
		.where(eq(project.id, p.id));
	forgetProject(ctx, key);
	return { key: newKey };
}

export async function setProjectArchived(
	ctx: AppContext,
	key: string,
	archived: boolean
): Promise<void> {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	await ctx.db
		.update(project)
		.set({ archivedAt: archived ? new Date() : null })
		.where(eq(project.id, p.id));
	forgetProject(ctx, key);
}

/** プロジェクトの参加者（名前順）。batch にも入れられる */
export function membersQuery(db: DB, of: ProjectCond) {
	return db
		.select({
			id: user.id,
			name: user.name,
			email: user.email,
			role: user.role,
			direct: projectMember.direct
		})
		.from(projectMember)
		.innerJoin(user, eq(user.id, projectMember.userId))
		.where(of(projectMember.projectId))
		.orderBy(asc(user.name));
}

export async function listMembers(ctx: AppContext, key: string) {
	const p = await requireProject(ctx, key);
	return membersQuery(ctx.db, byProjectId(p.id));
}

export async function addMember(ctx: AppContext, key: string, userId: string): Promise<void> {
	await addMembers(ctx, key, [userId]);
}

/**
 * プロジェクトに何人もまとめて個人として追加する（既に参加していれば何もしない）。
 * 追加できない人が 1 人でもいれば、誰も追加しない
 */
export async function addMembers(ctx: AppContext, key: string, userIds: string[]): Promise<void> {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	const ids = [...new Set(userIds)];
	if (ids.length === 0) throw new AppError('validation', '追加するユーザーを選んでください');
	const found = await ctx.db
		.select({ disabledAt: user.disabledAt, role: user.role })
		.from(user)
		.where(inList(user.id, ids));
	if (found.length !== ids.length || found.some((u) => u.disabledAt || u.role === 'admin')) {
		throw new AppError(
			'validation',
			'追加できないユーザーです（管理者は全プロジェクトに参加済みです）'
		);
	}
	// チーム経由で入っていれば、個人としても追加した印を立てる（チームから外れても残る）。
	// 人数によらず変数を増やさないよう、user から選んで入れる
	await ctx.db
		.insert(projectMember)
		.select(
			ctx.db
				.select({
					projectId: sql<string>`${p.id}`.as('project_id'),
					userId: user.id,
					direct: sql<boolean>`1`.as('direct')
				})
				.from(user)
				.where(inList(user.id, ids))
		)
		.onConflictDoUpdate({
			target: [projectMember.projectId, projectMember.userId],
			set: { direct: true }
		});
}

export async function removeMember(ctx: AppContext, key: string, userId: string): Promise<void> {
	authorize(ctx.actor, 'project:manage');
	const p = await requireProject(ctx, key);
	const row = and(eq(projectMember.projectId, p.id), eq(projectMember.userId, userId));
	const [m] = await ctx.db
		.select({ direct: projectMember.direct, viaTeam: sql`${teamPathExists()}`.mapWith(Boolean) })
		.from(projectMember)
		.where(row);
	if (m && !m.direct && m.viaTeam) {
		throw new AppError(
			'validation',
			'チーム経由で参加しているので、個人としては外せません。チームから外すか、このプロジェクトからチームを外してください'
		);
	}
	// チーム経由でも入っていれば、個人として追加した印だけを外す（参加は残る）。そうでなければ行を消す。
	// 担当から外す処理は project_member_unassign トリガーが行う
	await ctx.db.batch([
		ctx.db.update(projectMember).set({ direct: false }).where(and(row, teamPathExists())),
		ctx.db.delete(projectMember).where(and(row, not(teamPathExists())))
	]);
}

/** 担当者にできる人（有効な管理者と参加者）。batch にも入れられる */
export function assignableUsersQuery(db: DB, of: ProjectCond) {
	// 「管理者または参加者」を OR で書くと、SQLite はユーザー表を全件読む（インスタンスのユーザーの数だけ D1 の読み取りが
	// 増える）。参加者（参加の索引から結合）と管理者（部分索引 user_admin_idx。条件はリテラルで書く）を別々に引いて合わせる。
	// UNION で、参加の行が残っている管理者を 1 回にする。「ID の一覧で user を引く」形より、結合のほうが読む行が少ない
	const members = db
		.select({ id: user.id, name: user.name, role: user.role })
		.from(projectMember)
		.innerJoin(user, eq(user.id, projectMember.userId))
		.where(and(of(projectMember.projectId), isNull(user.disabledAt)));
	const admins = db
		.select({ id: user.id, name: user.name, role: user.role })
		.from(user)
		.where(and(sql`${user.role} = 'admin'`, isNull(user.disabledAt)));
	return union(members, admins).orderBy(sql`"name"`);
}

export async function listAssignableUsers(db: DB, projectId: string) {
	return assignableUsersQuery(db, byProjectId(projectId));
}
