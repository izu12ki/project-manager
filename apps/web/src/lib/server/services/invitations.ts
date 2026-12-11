import { and, asc, desc, eq, isNull, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { inList, insertChunks } from '../db/limits';
import { uuidv7 } from 'uuidv7';
import * as v from 'valibot';
import { authorize, type Role } from '../authz';
import type { AppContext, BaseContext } from '../context';
import type { DB } from '../db';
import {
	invitation,
	invitationProject,
	invitationTeam,
	project,
	projectMember,
	projectTeam,
	team,
	teamMember,
	user
} from '../db/schema';
import { AppError, isUniqueViolation } from '../errors';
import { mailFailureReason, type MailMessage } from '../mailer';
import { invitationMail } from '../mailer/templates';
import { randomToken, sha256Hex } from '../tokens';
import { EmailSchema, NameSchema, parse, PasswordKeySchema } from '../validation';
import { credentialUserInserts } from './credentials';
import { byProjectId, type ProjectCond } from './project-access';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVALID_INVITE = '招待リンクが無効か、期限切れです。管理者に再発行を依頼してください';
const NO_PROJECT_OR_TEAM_LEFT =
	'この招待の参加プロジェクトとチームがなくなりました。招待を取り消して、招待し直してください';
const NO_PROJECT_OR_TEAM = '参加プロジェクトかチームを選択してください';

const CreateInput = v.object({
	email: EmailSchema,
	role: v.picklist(['admin', 'member', 'guest', 'viewer'], 'ロールを選択してください'),
	projectIds: v.optional(v.array(v.string()), []),
	teamIds: v.optional(v.array(v.string()), []),
	name: v.optional(v.union([v.literal(''), NameSchema]), '')
});

/** 招待（ID の配列か副問い合わせで絞る）の参加プロジェクトの行（名前順）。batch にも入れられる */
export function invitationProjectsQuery(db: DB, invitationIds: string[] | SQLWrapper) {
	return db
		.select({ invitationId: invitationProject.invitationId, id: project.id, name: project.name })
		.from(invitationProject)
		.innerJoin(project, eq(project.id, invitationProject.projectId))
		.where(inList(invitationProject.invitationId, invitationIds))
		.orderBy(asc(project.name));
}

/** 招待（ID の配列か副問い合わせで絞る）の入るチームの行（名前順）。batch にも入れられる */
export function invitationTeamsQuery(db: DB, invitationIds: string[] | SQLWrapper) {
	return db
		.select({ invitationId: invitationTeam.invitationId, id: team.id, name: team.name })
		.from(invitationTeam)
		.innerJoin(team, eq(team.id, invitationTeam.teamId))
		.where(inList(invitationTeam.invitationId, invitationIds))
		.orderBy(asc(team.name));
}

/** invitationProjectsQuery・invitationTeamsQuery の行 */
type InvitationRefRow = { invitationId: string; id: string; name: string };

function groupByInvitation(rows: InvitationRefRow[]) {
	const map = new Map<string, { id: string; name: string }[]>();
	for (const { invitationId, id, name } of rows) {
		map.set(invitationId, [...(map.get(invitationId) ?? []), { id, name }]);
	}
	return map;
}

/** 招待ごとの参加プロジェクトと入るチーム（どちらも名前順） */
async function refsOf(ctx: AppContext, invitationIds: string[]) {
	if (invitationIds.length === 0) {
		return { projects: groupByInvitation([]), teams: groupByInvitation([]) };
	}
	const [projects, teams] = await ctx.readBatch([
		invitationProjectsQuery(ctx.db, invitationIds),
		invitationTeamsQuery(ctx.db, invitationIds)
	]);
	return { projects: groupByInvitation(projects), teams: groupByInvitation(teams) };
}

/** rows に、引き継ぐ招待（招待ごとの行）にあってまだないものを足す */
function withInherited(
	rows: { id: string; name: string }[],
	from: Map<string, { id: string; name: string }[]>
) {
	const merged = [...rows];
	for (const r of [...from.values()].flat()) {
		if (!merged.some((m) => m.id === r.id)) merged.push(r);
	}
	return merged;
}

/** 重複を除いた名前順の名前 */
function uniqueNames(rows: { name: string }[]): string[] {
	return [...new Set(rows.map((r) => r.name))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * 招待を受けると参加するプロジェクトの名前（直接選んだもの ∪ 選んだチームが入っているもの。重複なし・名前順）。
 * 招待された本人に見せるもの（メール・招待を受ける画面）なので、チーム名は出さない
 */
async function projectNamesOf(db: DB, invitationId: string): Promise<string[]> {
	const rows = await db
		.select({ name: project.name })
		.from(project)
		.where(
			or(
				inList(
					project.id,
					db
						.select({ id: invitationProject.projectId })
						.from(invitationProject)
						.where(eq(invitationProject.invitationId, invitationId))
				),
				inList(
					project.id,
					db
						.select({ id: projectTeam.projectId })
						.from(invitationTeam)
						.innerJoin(projectTeam, eq(projectTeam.teamId, invitationTeam.teamId))
						.where(eq(invitationTeam.invitationId, invitationId))
				)
			)
		);
	return uniqueNames(rows);
}

export async function createInvitation(
	ctx: AppContext,
	input: unknown,
	opts: { sendMail?: boolean } = {}
): Promise<{ url: string; mail: MailMessage; mailError: string | null }> {
	authorize(ctx.actor, 'user:manage');
	const data = parse(CreateInput, input);
	const projectIds = [...new Set(data.projectIds.filter(Boolean))];
	const teamIds = [...new Set(data.teamIds.filter(Boolean))];
	if (data.role !== 'admin' && projectIds.length === 0 && teamIds.length === 0) {
		throw new AppError('validation', NO_PROJECT_OR_TEAM, { projectIds: [NO_PROJECT_OR_TEAM] });
	}
	// 空の一覧で絞ると常に偽になり、表は読まない（inList）
	const [projectRows, teamRows] = await ctx.readBatch([
		ctx.db
			.select({ id: project.id, name: project.name })
			.from(project)
			.where(inList(project.id, projectIds)),
		ctx.db.select({ id: team.id, name: team.name }).from(team).where(inList(team.id, teamIds))
	]);
	if (projectRows.length !== projectIds.length) {
		throw new AppError('validation', 'プロジェクトが見つかりません', {
			projectIds: ['プロジェクトが見つかりません']
		});
	}
	if (teamRows.length !== teamIds.length) {
		throw new AppError('validation', 'チームが見つかりません', {
			teamIds: ['チームが見つかりません']
		});
	}
	const [existing] = await ctx.db
		.select({ id: user.id })
		.from(user)
		.where(eq(user.email, data.email));
	if (existing)
		throw new AppError('conflict', 'このメールアドレスのユーザーは既に登録されています');

	// 同じメールの未承諾の招待は、新しいリンク 1 つにまとめる（古いリンクは使えなくなる）。
	// 期限内の招待の参加プロジェクトとチームは引き継ぎ、別のプロジェクトから招待しても前に招待された
	// プロジェクトに入れるようにする。ロールは新しい招待のもの。名前も、指定がなければ引き継ぐ
	const pending = await ctx.db
		.select({ id: invitation.id, expiresAt: invitation.expiresAt, name: invitation.name })
		.from(invitation)
		.where(and(eq(invitation.email, data.email), isNull(invitation.acceptedAt)));
	const livePending = pending.filter((p) => p.expiresAt.getTime() >= Date.now());
	const live = livePending.map((p) => p.id);
	const name = data.name || livePending.find((p) => p.name)?.name || null;
	const inherited = await refsOf(ctx, live);
	const projects = withInherited(projectRows, inherited.projects);
	const teams = withInherited(teamRows, inherited.teams);
	// メールに出すプロジェクトの名前（受ける画面の projectNamesOf と同じもの）。チームを選んでいなければ問い合わせない
	// （ユーザーの取り込みは 1 リクエストで何人も招待するので、1 人あたりの問い合わせを増やさない。backlog-users.ts の IMPORT_CHUNK）
	const teamProjects =
		teams.length === 0
			? []
			: await ctx.db
					.select({ name: project.name })
					.from(projectTeam)
					.innerJoin(project, eq(project.id, projectTeam.projectId))
					.where(
						inList(
							projectTeam.teamId,
							teams.map((t) => t.id)
						)
					);

	const token = randomToken();
	const id = uuidv7();
	await ctx.db.batch([
		ctx.db
			.delete(invitation)
			.where(and(eq(invitation.email, data.email), isNull(invitation.acceptedAt))),
		ctx.db.insert(invitation).values({
			id,
			email: data.email,
			role: data.role,
			name,
			tokenHash: await sha256Hex(token),
			invitedBy: ctx.actor.id,
			expiresAt: new Date(Date.now() + INVITE_TTL_MS)
		}),
		...insertChunks(
			invitationProject,
			projects.map((p) => ({ invitationId: id, projectId: p.id }))
		).map((part) => ctx.db.insert(invitationProject).values(part)),
		...insertChunks(
			invitationTeam,
			teams.map((t) => ({ invitationId: id, teamId: t.id }))
		).map((part) => ctx.db.insert(invitationTeam).values(part))
	]);

	const url = `${ctx.baseUrl}/invite/${token}`;
	const mail: MailMessage = {
		to: data.email,
		...invitationMail({
			url,
			inviterName: ctx.actor.name,
			projectNames: uniqueNames([...projects, ...teamProjects])
		})
	};
	// sendMail: false のときは送らずに返す（まとめて招待するときは呼び出し側が間隔を空けて送る）。
	// 送るときは結果を待ち、送れなければ画面で伝える（招待はできているので、リンクを直接渡してもらう）
	let mailError: string | null = null;
	if (opts.sendMail ?? true) {
		try {
			await ctx.mailer.send(mail);
		} catch (e) {
			console.error('invitation mail failed', e);
			const reason = mailFailureReason(e);
			mailError = `招待メールを送れませんでした。${reason ? `${reason}。` : ''}`;
		}
	}
	return { url, mail, mailError };
}

async function findPending(ctx: AppContext, invitationId: string) {
	const [row] = await ctx.db
		.select()
		.from(invitation)
		.where(and(eq(invitation.id, invitationId), isNull(invitation.acceptedAt)));
	if (!row) throw new AppError('not_found', '招待が見つかりません');
	return row;
}

export async function reissueInvitation(
	ctx: AppContext,
	invitationId: string
): Promise<{ url: string }> {
	authorize(ctx.actor, 'user:manage');
	const row = await findPending(ctx, invitationId);
	// 期限切れの招待は createInvitation で引き継がれないので、参加プロジェクトとチームをここで渡す
	const refs = await refsOf(ctx, [row.id]);
	const projectIds = (refs.projects.get(row.id) ?? []).map((p) => p.id);
	const teamIds = (refs.teams.get(row.id) ?? []).map((t) => t.id);
	// 選んでいたチームを消した招待は空になる。再発行の画面には選ぶ欄がないので、作り直しを案内する
	if (row.role !== 'admin' && projectIds.length === 0 && teamIds.length === 0) {
		throw new AppError('validation', NO_PROJECT_OR_TEAM_LEFT);
	}
	const { url } = await createInvitation(
		ctx,
		{
			email: row.email,
			role: row.role,
			projectIds,
			teamIds,
			name: row.name ?? ''
		},
		{ sendMail: false }
	);
	return { url };
}

export async function revokeInvitation(ctx: AppContext, invitationId: string): Promise<void> {
	authorize(ctx.actor, 'user:manage');
	await findPending(ctx, invitationId);
	await ctx.db.delete(invitation).where(eq(invitation.id, invitationId));
}

export interface PendingInvitation {
	id: string;
	email: string;
	role: Role;
	projects: { id: string; name: string }[];
	/** 受け入れたときに入るチーム（名前順）。管理者だけが見る */
	teams: { id: string; name: string }[];
	expiresAt: Date;
	expired: boolean;
}

/**
 * 招待を受け入れるとそのプロジェクトに参加するか（参加プロジェクトに選んだか、選んだチームがそのプロジェクトに入っている）。
 * invitation を読む文の条件に使う
 */
export function joinsProject(db: DB, of: ProjectCond): SQL {
	return or(
		inList(
			invitation.id,
			db
				.select({ id: invitationProject.invitationId })
				.from(invitationProject)
				.where(of(invitationProject.projectId))
		),
		inList(
			invitation.id,
			db
				.select({ id: invitationTeam.invitationId })
				.from(projectTeam)
				.innerJoin(invitationTeam, eq(invitationTeam.teamId, projectTeam.teamId))
				.where(of(projectTeam.projectId))
		)
	)!;
}

/** 受諾されていない招待（新しい順）。of を渡すと、そのプロジェクトに参加する招待に限る。batch にも入れられる */
export function pendingInvitationsQuery(db: DB, of?: ProjectCond) {
	return db
		.select({
			id: invitation.id,
			email: invitation.email,
			role: invitation.role,
			expiresAt: invitation.expiresAt
		})
		.from(invitation)
		.where(and(isNull(invitation.acceptedAt), of ? joinsProject(db, of) : undefined))
		.orderBy(desc(invitation.createdAt));
}

/** pendingInvitationsQuery・invitationProjectsQuery・invitationTeamsQuery の行から PendingInvitation を作る */
export function toPendingInvitations(
	rows: Awaited<ReturnType<typeof pendingInvitationsQuery>>,
	projectRows: InvitationRefRow[],
	teamRows: InvitationRefRow[]
): PendingInvitation[] {
	const projects = groupByInvitation(projectRows);
	const teams = groupByInvitation(teamRows);
	const now = Date.now();
	return rows.map((r) => ({
		...r,
		projects: projects.get(r.id) ?? [],
		teams: teams.get(r.id) ?? [],
		expired: r.expiresAt.getTime() < now
	}));
}

export async function listPendingInvitations(
	ctx: AppContext,
	filter: { projectId?: string } = {}
): Promise<PendingInvitation[]> {
	authorize(ctx.actor, 'user:manage');
	const rows = await pendingInvitationsQuery(
		ctx.db,
		filter.projectId ? byProjectId(filter.projectId) : undefined
	);
	const ids = rows.map((r) => r.id);
	if (ids.length === 0) return [];
	const [projectRows, teamRows] = await ctx.readBatch([
		invitationProjectsQuery(ctx.db, ids),
		invitationTeamsQuery(ctx.db, ids)
	]);
	return toPendingInvitations(rows, projectRows, teamRows);
}

async function findValidByToken(db: DB, token: string) {
	const [row] = await db
		.select()
		.from(invitation)
		.where(eq(invitation.tokenHash, await sha256Hex(token)));
	if (!row || row.acceptedAt || row.expiresAt.getTime() < Date.now()) return null;
	return row;
}

export async function getInvitationByToken(db: DB, token: string) {
	const row = await findValidByToken(db, token);
	if (!row) return null;
	return {
		email: row.email,
		role: row.role,
		projectNames: await projectNamesOf(db, row.id),
		name: row.name
	};
}

const AcceptInput = v.object({
	token: v.string(),
	name: NameSchema,
	passwordKey: PasswordKeySchema
});

export async function acceptInvitation(
	base: BaseContext,
	input: unknown
): Promise<{ email: string }> {
	const data = parse(AcceptInput, input);
	const inv = await findValidByToken(base.db, data.token);
	if (!inv) throw new AppError('not_found', INVALID_INVITE);
	const duplicate = new AppError('conflict', 'このメールアドレスのユーザーは既に登録されています');
	const [dup] = await base.db.select({ id: user.id }).from(user).where(eq(user.email, inv.email));
	if (dup) throw duplicate;
	const passwordHash = await base.hashPassword(data.passwordKey);

	// D1 はトランザクションを使えないので、先に招待を使用済みにし（条件付き update で 1 回だけ成功する）、
	// ユーザーの作成に失敗したら未使用に戻す
	const claimed = await base.db
		.update(invitation)
		.set({ acceptedAt: new Date() })
		.where(and(eq(invitation.id, inv.id), isNull(invitation.acceptedAt)))
		.returning({ id: invitation.id });
	if (claimed.length === 0) throw new AppError('not_found', INVALID_INVITE);
	const { id: userId, statements } = credentialUserInserts(base.db, {
		name: data.name,
		email: inv.email,
		role: inv.role,
		passwordHash
	});
	// チーム経由の参加を先に入れ、直接選んだプロジェクトは後から direct を真にする（両方で選ばれたプロジェクトは個人の参加になる）。
	// 受ける前に消されたチームは invitation_team の行も消えているので、何もしない
	try {
		await base.db.batch([
			...statements,
			base.db.insert(teamMember).select(
				base.db
					.select({ teamId: invitationTeam.teamId, userId: sql<string>`${userId}`.as('user_id') })
					.from(invitationTeam)
					.where(eq(invitationTeam.invitationId, inv.id))
			),
			base.db
				.insert(projectMember)
				.select(
					base.db
						.select({
							projectId: projectTeam.projectId,
							userId: sql<string>`${userId}`.as('user_id'),
							direct: sql<boolean>`0`.as('direct')
						})
						.from(invitationTeam)
						.innerJoin(projectTeam, eq(projectTeam.teamId, invitationTeam.teamId))
						.where(eq(invitationTeam.invitationId, inv.id))
				)
				.onConflictDoNothing(),
			base.db
				.insert(projectMember)
				.select(
					base.db
						.select({
							projectId: invitationProject.projectId,
							userId: sql<string>`${userId}`.as('user_id'),
							direct: sql<boolean>`1`.as('direct')
						})
						.from(invitationProject)
						.where(eq(invitationProject.invitationId, inv.id))
				)
				.onConflictDoUpdate({
					target: [projectMember.projectId, projectMember.userId],
					set: { direct: true }
				})
		]);
	} catch (e) {
		await base.db.update(invitation).set({ acceptedAt: null }).where(eq(invitation.id, inv.id));
		if (isUniqueViolation(e, 'user.email')) throw duplicate;
		throw e;
	}
	return { email: inv.email };
}
