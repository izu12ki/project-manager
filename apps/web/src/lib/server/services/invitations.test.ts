import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MAIL_PLAN_RESTRICTED } from '#lib/mail.ts';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { invitation, invitationProject, projectMember, teamMember, user } from '../db/schema';
import { sha256Hex } from '../tokens';
import { createTestBase, createTestDb, ctxOf, seedProject, seedUser } from '../test-utils';
import {
	acceptInvitation,
	createInvitation,
	getInvitationByToken,
	listPendingInvitations,
	reissueInvitation,
	revokeInvitation
} from './invitations';
import { addProjectTeam, createTeam, deleteTeam } from './teams';

const tokenOf = (url: string) => url.split('/invite/')[1];
/** ブラウザで作る鍵（16 進 64 文字）の代わり */
const KEY = 'a'.repeat(64);

describe('invitations', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor;
	let projectId: string;

	beforeEach(async () => {
		db = await createTestDb();
		base = createTestBase(db);
		admin = await seedUser(db, 'admin', '管理者');
		({ id: projectId } = await seedProject(db, { name: 'Acme' }));
	});

	it('招待メールを送れなかったら、招待はしたうえで画面に出す説明を返す', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		onTestFinished(() => err.mockRestore());
		const failing = (e: Error) =>
			createTestBase(db, {
				mailer: {
					send: async () => {
						throw e;
					}
				}
			});
		const input = (email: string) => ({ email, role: 'member', projectIds: [projectId] });

		// Cloudflare Email Sending の無料プランで、確認していない宛先に送ったとき
		const restricted = Object.assign(new Error('recipient not allowed by plan'), {
			code: 'E_RECIPIENT_PLAN_RESTRICTED'
		});
		const a = await createInvitation(ctxOf(failing(restricted), admin), input('a@example.com'));
		expect(a.mailError).toBe(`招待メールを送れませんでした。${MAIL_PLAN_RESTRICTED}。`);

		// それ以外の失敗は理由を出さない（ログで見る）
		const b = await createInvitation(
			ctxOf(failing(new Error('500')), admin),
			input('b@example.com')
		);
		expect(b.mailError).toBe('招待メールを送れませんでした。');

		const rows = await db.select({ email: invitation.email }).from(invitation);
		expect(rows.map((r) => r.email).sort()).toEqual(['a@example.com', 'b@example.com']);
		expect(err).toHaveBeenCalledWith('invitation mail failed', restricted);
	});

	it('admin 以外は招待できない', async () => {
		const member = await seedUser(db, 'member');
		await expect(
			createInvitation(ctxOf(base, member), {
				email: 'x@example.com',
				role: 'member',
				projectIds: [projectId]
			})
		).rejects.toMatchObject({ code: 'forbidden' });
	});

	it('招待するとリンクを返し、メールを送り、DB にはハッシュだけ保存する', async () => {
		const { url, mailError } = await createInvitation(ctxOf(base, admin), {
			email: 'Guest@Example.com',
			role: 'guest',
			projectIds: [projectId]
		});
		expect(url).toMatch(/^http:\/\/localhost:5173\/invite\/[A-Za-z0-9_-]{43}$/);
		expect(mailError).toBeNull();
		expect(base.sent).toHaveLength(1);
		expect(base.sent[0].to).toBe('guest@example.com');
		expect(base.sent[0].text).toContain(url);
		const [row] = await db.select().from(invitation);
		expect(row.tokenHash).not.toBe(tokenOf(url));
		expect(await getInvitationByToken(db, tokenOf(url))).toEqual({
			email: 'guest@example.com',
			role: 'guest',
			projectNames: ['Acme'],
			name: null
		});
	});

	it('メンバー・ゲストとも参加プロジェクトが必須', async () => {
		for (const role of ['guest', 'member']) {
			await expect(
				createInvitation(ctxOf(base, admin), { email: 'g@example.com', role, projectIds: [] })
			).rejects.toMatchObject({ code: 'validation' });
		}
	});

	it('管理者のロールなら参加プロジェクトなしで招待できる', async () => {
		const { url } = await createInvitation(ctxOf(base, admin), {
			email: 'a2@example.com',
			role: 'admin',
			projectIds: []
		});
		expect(base.sent[0].subject).toContain('Tact');
		await acceptInvitation(base, { token: tokenOf(url), name: 'A2', passwordKey: KEY });
		const [u] = await db.select().from(user).where(eq(user.email, 'a2@example.com'));
		expect(
			await db.select().from(projectMember).where(eq(projectMember.userId, u.id))
		).toHaveLength(0);
	});

	it('招待に名前を持たせると、招待を受ける画面に出る', async () => {
		const { url } = await createInvitation(ctxOf(base, admin), {
			email: 'n@example.com',
			role: 'member',
			projectIds: [projectId],
			name: ' 鈴木 花子 '
		});
		expect((await getInvitationByToken(db, tokenOf(url)))?.name).toBe('鈴木 花子');
	});

	it('名前なしで招待し直すと前の招待の名前を引き継ぎ、再発行でも残る', async () => {
		const ctx = ctxOf(base, admin);
		await createInvitation(ctx, {
			email: 'n@example.com',
			role: 'member',
			projectIds: [projectId],
			name: '鈴木 花子'
		});
		const { url } = await createInvitation(ctx, {
			email: 'n@example.com',
			role: 'member',
			projectIds: [projectId]
		});
		expect((await getInvitationByToken(db, tokenOf(url)))?.name).toBe('鈴木 花子');
		const [row] = await db.select().from(invitation);
		const { url: again } = await reissueInvitation(ctx, row.id);
		expect((await getInvitationByToken(db, tokenOf(again)))?.name).toBe('鈴木 花子');
	});

	it('名前が 51 文字なら validation', async () => {
		await expect(
			createInvitation(ctxOf(base, admin), {
				email: 'n@example.com',
				role: 'member',
				projectIds: [projectId],
				name: 'あ'.repeat(51)
			})
		).rejects.toMatchObject({ code: 'validation' });
	});

	it('複数のプロジェクトに招待でき、受諾するとすべてに参加する', async () => {
		const { id: other } = await seedProject(db, { key: 'BETA', name: 'Beta' });
		const { url } = await createInvitation(ctxOf(base, admin), {
			email: 'm@example.com',
			role: 'member',
			projectIds: [projectId, other]
		});
		expect(base.sent[0].subject).toContain('「Acme」「Beta」');
		expect((await getInvitationByToken(db, tokenOf(url)))?.projectNames).toEqual(['Acme', 'Beta']);
		await acceptInvitation(base, { token: tokenOf(url), name: 'M', passwordKey: KEY });
		const [u] = await db.select().from(user).where(eq(user.email, 'm@example.com'));
		const joined = await db.select().from(projectMember).where(eq(projectMember.userId, u.id));
		expect(joined.map((m) => m.projectId).sort()).toEqual([projectId, other].sort());
	});

	it('同じメールに別のプロジェクトから招待し直すと、前の招待のプロジェクトを引き継ぐ', async () => {
		const { id: other } = await seedProject(db, { key: 'BETA', name: 'Beta' });
		const ctx = ctxOf(base, admin);
		const { url: first } = await createInvitation(ctx, {
			email: 'g@example.com',
			role: 'member',
			projectIds: [projectId]
		});
		const { url: second } = await createInvitation(ctx, {
			email: 'g@example.com',
			role: 'guest',
			projectIds: [other]
		});
		expect(await getInvitationByToken(db, tokenOf(first))).toBeNull();
		expect(await getInvitationByToken(db, tokenOf(second))).toMatchObject({
			role: 'guest',
			projectNames: ['Acme', 'Beta']
		});
		expect(base.sent[1].subject).toContain('「Acme」「Beta」');
		expect(await listPendingInvitations(ctx)).toHaveLength(1);
		await acceptInvitation(base, { token: tokenOf(second), name: 'G', passwordKey: KEY });
		const [u] = await db.select().from(user).where(eq(user.email, 'g@example.com'));
		const joined = await db.select().from(projectMember).where(eq(projectMember.userId, u.id));
		expect(joined.map((m) => m.projectId).sort()).toEqual([projectId, other].sort());
	});

	it('期限切れの招待のプロジェクトは引き継がない', async () => {
		const { id: other } = await seedProject(db, { key: 'BETA', name: 'Beta' });
		const ctx = ctxOf(base, admin);
		await createInvitation(ctx, { email: 'g@example.com', role: 'guest', projectIds: [projectId] });
		await db.update(invitation).set({ expiresAt: new Date(Date.now() - 1000) });
		const { url } = await createInvitation(ctx, {
			email: 'g@example.com',
			role: 'guest',
			projectIds: [other]
		});
		expect((await getInvitationByToken(db, tokenOf(url)))?.projectNames).toEqual(['Beta']);
		expect(await listPendingInvitations(ctx)).toHaveLength(1);
	});

	it('登録済みのメールアドレスは conflict', async () => {
		await expect(
			createInvitation(ctxOf(base, admin), {
				email: admin.email,
				role: 'member',
				projectIds: [projectId]
			})
		).rejects.toMatchObject({ code: 'conflict' });
	});

	it('受諾するとユーザーを作り、プロジェクトに参加させ、リンクは再利用できない', async () => {
		const { url } = await createInvitation(ctxOf(base, admin), {
			email: 'guest@example.com',
			role: 'guest',
			projectIds: [projectId]
		});
		const input = { token: tokenOf(url), name: '顧客', passwordKey: KEY };

		expect(await acceptInvitation(base, input)).toEqual({ email: 'guest@example.com' });

		const [u] = await db.select().from(user).where(eq(user.email, 'guest@example.com'));
		expect(u.role).toBe('guest');
		expect(
			await db.select().from(projectMember).where(eq(projectMember.userId, u.id))
		).toHaveLength(1);
		await expect(acceptInvitation(base, input)).rejects.toMatchObject({ code: 'not_found' });
		expect(await getInvitationByToken(db, tokenOf(url))).toBeNull();
	});

	it('同じメール宛ての招待 2 件を同時に受諾したら、失敗した側の招待は未使用に戻る', async () => {
		// 2 件とも重複チェックを通り、後から実行された登録が user_email_uq で失敗する状況
		const tokens = ['token-a', 'token-b'];
		for (const [i, token] of tokens.entries()) {
			const id = `inv-${i}`;
			await db.insert(invitation).values({
				id,
				email: 'same@example.com',
				role: 'member',
				tokenHash: await sha256Hex(token),
				invitedBy: admin.id,
				expiresAt: new Date(Date.now() + 60_000)
			});
			await db.insert(invitationProject).values({ invitationId: id, projectId });
		}

		const results = await Promise.allSettled(
			tokens.map((token) => acceptInvitation(base, { token, name: 'S', passwordKey: KEY }))
		);

		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		const failed = results.findIndex((r) => r.status === 'rejected');
		const reason = results[failed].status === 'rejected' && results[failed].reason;
		expect(reason).toMatchObject({ code: 'conflict' });
		expect(await db.select().from(user).where(eq(user.email, 'same@example.com'))).toHaveLength(1);
		const [left] = await db
			.select()
			.from(invitation)
			.where(eq(invitation.id, `inv-${failed}`));
		expect(left.acceptedAt).toBeNull();
	});

	it('アドミンとして招待でき、受諾したユーザーの role が admin になる', async () => {
		const { url } = await createInvitation(ctxOf(base, admin), {
			email: 'boss@example.com',
			role: 'admin',
			projectIds: [projectId]
		});
		await acceptInvitation(base, {
			token: tokenOf(url),
			name: '管理者2',
			passwordKey: KEY
		});
		const [u] = await db.select().from(user).where(eq(user.email, 'boss@example.com'));
		expect(u.role).toBe('admin');
	});

	it('期限切れのリンクは使えない', async () => {
		const { url } = await createInvitation(ctxOf(base, admin), {
			email: 'm@example.com',
			role: 'member',
			projectIds: [projectId]
		});
		await db.update(invitation).set({ expiresAt: new Date(Date.now() - 1000) });
		expect(await getInvitationByToken(db, tokenOf(url))).toBeNull();
		await expect(
			acceptInvitation(base, { token: tokenOf(url), name: 'M', passwordKey: KEY })
		).rejects.toMatchObject({ code: 'not_found' });
		expect(await db.select().from(user)).toHaveLength(1);
	});

	it('鍵でない値（生のパスワード）では受諾できない', async () => {
		const { url } = await createInvitation(ctxOf(base, admin), {
			email: 'm@example.com',
			role: 'member',
			projectIds: [projectId]
		});
		await expect(
			acceptInvitation(base, { token: tokenOf(url), name: 'M', password: 'password-1234' })
		).rejects.toMatchObject({ code: 'validation' });
		expect(await getInvitationByToken(db, tokenOf(url))).not.toBeNull();
	});

	it('再発行すると古いリンクは無効になり、メールは送らない', async () => {
		const ctx = ctxOf(base, admin);
		const { url: oldUrl } = await createInvitation(ctx, {
			email: 'm@example.com',
			role: 'member',
			projectIds: [projectId]
		});
		const [pending] = await listPendingInvitations(ctx);
		const { url: newUrl } = await reissueInvitation(ctx, pending.id);

		expect(newUrl).not.toBe(oldUrl);
		expect(await getInvitationByToken(db, tokenOf(oldUrl))).toBeNull();
		expect(await getInvitationByToken(db, tokenOf(newUrl))).not.toBeNull();
		expect(base.sent).toHaveLength(1);
		expect(await listPendingInvitations(ctx)).toHaveLength(1);
	});

	it('取り消すと一覧から消える', async () => {
		const ctx = ctxOf(base, admin);
		await createInvitation(ctx, {
			email: 'm@example.com',
			role: 'member',
			projectIds: [projectId]
		});
		const [pending] = await listPendingInvitations(ctx);
		await revokeInvitation(ctx, pending.id);
		expect(await listPendingInvitations(ctx)).toHaveLength(0);
	});

	it('再発行後、古いトークンでは受諾できない', async () => {
		const ctx = ctxOf(base, admin);
		const { url: oldUrl } = await createInvitation(ctx, {
			email: 'm@example.com',
			role: 'member',
			projectIds: [projectId]
		});
		const [pending] = await listPendingInvitations(ctx);
		await reissueInvitation(ctx, pending.id);

		await expect(
			acceptInvitation(base, { token: tokenOf(oldUrl), name: 'X', passwordKey: KEY })
		).rejects.toMatchObject({ code: 'not_found' });
		expect(await db.select().from(user)).toHaveLength(1);
	});

	it('取り消し後、そのトークンでは受諾できない', async () => {
		const ctx = ctxOf(base, admin);
		const { url } = await createInvitation(ctx, {
			email: 'm@example.com',
			role: 'member',
			projectIds: [projectId]
		});
		const [pending] = await listPendingInvitations(ctx);
		await revokeInvitation(ctx, pending.id);

		await expect(
			acceptInvitation(base, { token: tokenOf(url), name: 'X', passwordKey: KEY })
		).rejects.toMatchObject({ code: 'not_found' });
		expect(await db.select().from(user)).toHaveLength(1);
	});

	it('受諾時にメールが既に登録されていたら conflict で、招待は使用済みにならない', async () => {
		const { url } = await createInvitation(ctxOf(base, admin), {
			email: 'dup@example.com',
			role: 'member',
			projectIds: [projectId]
		});
		await db.insert(user).values({
			id: 'u-dup',
			name: 'Dup',
			email: 'dup@example.com',
			role: 'member',
			emailVerified: true
		});

		await expect(
			acceptInvitation(base, { token: tokenOf(url), name: 'X', passwordKey: KEY })
		).rejects.toMatchObject({ code: 'conflict' });
		const [inv] = await db.select().from(invitation);
		expect(inv.acceptedAt).toBeNull();
	});

	it('プロジェクトで絞り込める', async () => {
		const ctx = ctxOf(base, admin);
		const { id: other } = await seedProject(db, { key: 'BETA', name: 'Beta' });
		await createInvitation(ctx, { email: 'g@example.com', role: 'guest', projectIds: [projectId] });
		await createInvitation(ctx, { email: 'm@example.com', role: 'member', projectIds: [other] });
		const list = await listPendingInvitations(ctx, { projectId });
		expect(list.map((i) => i.email)).toEqual(['g@example.com']);
		expect(list[0]).toMatchObject({ projects: [{ id: projectId, name: 'Acme' }], expired: false });
	});

	describe('チーム', () => {
		let betaId: string;
		/** BETA と ACME に入っているチーム */
		let teamId: string;

		beforeEach(async () => {
			({ id: betaId } = await seedProject(db, { key: 'BETA', name: 'Beta' }));
			({ id: teamId } = await createTeam(ctxOf(base, admin), { name: '開発チーム' }));
			await addProjectTeam(ctxOf(base, admin), 'BETA', teamId);
		});

		async function accept(url: string, email: string) {
			await acceptInvitation(base, { token: tokenOf(url), name: 'T', passwordKey: KEY });
			const [u] = await db.select().from(user).where(eq(user.email, email));
			const projects = await db
				.select({ projectId: projectMember.projectId, direct: projectMember.direct })
				.from(projectMember)
				.where(eq(projectMember.userId, u.id));
			const teams = await db
				.select({ teamId: teamMember.teamId })
				.from(teamMember)
				.where(eq(teamMember.userId, u.id));
			return {
				projects: projects.sort((a, b) => a.projectId.localeCompare(b.projectId)),
				teams: teams.map((t) => t.teamId).sort()
			};
		}
		const byId = (rows: { projectId: string; direct: boolean }[]) =>
			rows.sort((a, b) => a.projectId.localeCompare(b.projectId));

		it('チームを選んで招待すると、受け入れたときにチームに入り、チームのプロジェクトに参加する', async () => {
			await addProjectTeam(ctxOf(base, admin), 'ACME', teamId);
			const { url } = await createInvitation(ctxOf(base, admin), {
				email: 't@example.com',
				role: 'member',
				teamIds: [teamId]
			});
			expect(await accept(url, 't@example.com')).toEqual({
				projects: byId([
					{ projectId, direct: false },
					{ projectId: betaId, direct: false }
				]),
				teams: [teamId]
			});
		});

		it('プロジェクトとチームの両方で同じプロジェクトを選ぶと、direct は真', async () => {
			await addProjectTeam(ctxOf(base, admin), 'ACME', teamId);
			const { url } = await createInvitation(ctxOf(base, admin), {
				email: 't@example.com',
				role: 'member',
				projectIds: [projectId],
				teamIds: [teamId]
			});
			expect((await accept(url, 't@example.com')).projects).toEqual(
				byId([
					{ projectId, direct: true },
					{ projectId: betaId, direct: false }
				])
			);
		});

		it('管理者以外はプロジェクトかチームのどちらかが要る', async () => {
			const ctx = ctxOf(base, admin);
			for (const role of ['guest', 'member', 'viewer']) {
				await expect(
					createInvitation(ctx, { email: 'g@example.com', role, projectIds: [], teamIds: [] })
				).rejects.toMatchObject({
					code: 'validation',
					message: '参加プロジェクトかチームを選択してください',
					fields: { projectIds: ['参加プロジェクトかチームを選択してください'] }
				});
			}
			await expect(
				createInvitation(ctx, { email: 'g@example.com', role: 'guest', teamIds: ['nope'] })
			).rejects.toMatchObject({
				code: 'validation',
				message: 'チームが見つかりません',
				fields: { teamIds: ['チームが見つかりません'] }
			});
			// チームだけなら通る
			await createInvitation(ctx, { email: 'g@example.com', role: 'guest', teamIds: [teamId] });
			expect((await listPendingInvitations(ctx)).map((i) => i.email)).toEqual(['g@example.com']);
		});

		it('メールと受け入れ画面にはチームのプロジェクト名が出て、チーム名は出ない', async () => {
			const ctx = ctxOf(base, admin);
			await addProjectTeam(ctx, 'ACME', teamId);
			await seedProject(db, { key: 'GAMMA', name: 'Gamma' });
			const { url } = await createInvitation(ctx, {
				email: 't@example.com',
				role: 'member',
				projectIds: [projectId],
				teamIds: [teamId]
			});
			// Acme は直接もチーム経由でも選ばれているが 1 回だけ。チームの入っていない Gamma は出ない
			expect(base.sent[0].subject).toContain('「Acme」「Beta」に招待されました');
			expect(base.sent[0].text).toContain('「Acme」「Beta」に招待されました');
			expect(`${base.sent[0].subject}\n${base.sent[0].text}`).not.toContain('開発チーム');
			const shown = await getInvitationByToken(db, tokenOf(url));
			expect(shown?.projectNames).toEqual(['Acme', 'Beta']);
			expect(JSON.stringify(shown)).not.toContain('開発チーム');
		});

		it('未承諾の招待をまとめるときと再発行で、チームを引き継ぐ', async () => {
			const ctx = ctxOf(base, admin);
			const { id: other } = await createTeam(ctx, { name: '営業チーム' });
			await createInvitation(ctx, { email: 't@example.com', role: 'member', teamIds: [teamId] });
			await createInvitation(ctx, {
				email: 't@example.com',
				role: 'member',
				projectIds: [projectId],
				teamIds: [other]
			});
			const [merged] = await listPendingInvitations(ctx);
			expect(merged.teams).toEqual([
				{ id: other, name: '営業チーム' },
				{ id: teamId, name: '開発チーム' }
			]);

			// 期限切れの招待は、まとめる処理では引き継がれない。再発行は自分のチームを渡す
			await db.update(invitation).set({ expiresAt: new Date(Date.now() - 1000) });
			const { url } = await reissueInvitation(ctx, merged.id);
			const [reissued] = await listPendingInvitations(ctx);
			expect(reissued.teams).toEqual(merged.teams);
			expect(reissued.projects).toEqual([{ id: projectId, name: 'Acme' }]);
			expect(await accept(url, 't@example.com')).toEqual({
				projects: byId([
					{ projectId, direct: true },
					{ projectId: betaId, direct: false }
				]),
				teams: [teamId, other].sort()
			});
		});

		it('チームしか選んでいない招待のチームを消すと、再発行は専用のメッセージで断る', async () => {
			const ctx = ctxOf(base, admin);
			await createInvitation(ctx, { email: 't@example.com', role: 'member', teamIds: [teamId] });
			const [pending] = await listPendingInvitations(ctx);
			await deleteTeam(ctx, teamId);
			await expect(reissueInvitation(ctx, pending.id)).rejects.toMatchObject({
				code: 'validation',
				message:
					'この招待の参加プロジェクトとチームがなくなりました。招待を取り消して、招待し直してください'
			});
		});

		it('受ける前にチームを消しても受け入れられる', async () => {
			const ctx = ctxOf(base, admin);
			const { url } = await createInvitation(ctx, {
				email: 't@example.com',
				role: 'member',
				projectIds: [projectId],
				teamIds: [teamId]
			});
			await deleteTeam(ctx, teamId);
			expect((await listPendingInvitations(ctx))[0].teams).toEqual([]);
			expect((await getInvitationByToken(db, tokenOf(url)))?.projectNames).toEqual(['Acme']);
			expect(await accept(url, 't@example.com')).toEqual({
				projects: [{ projectId, direct: true }],
				teams: []
			});
		});

		it('プロジェクトの招待中の一覧に、チーム経由で入る招待も出る', async () => {
			const ctx = ctxOf(base, admin);
			await addProjectTeam(ctx, 'ACME', teamId);
			await createInvitation(ctx, { email: 'team@example.com', role: 'guest', teamIds: [teamId] });
			await createInvitation(ctx, {
				email: 'both@example.com',
				role: 'guest',
				projectIds: [projectId],
				teamIds: [teamId]
			});
			await createInvitation(ctx, {
				email: 'beta@example.com',
				role: 'guest',
				projectIds: [betaId]
			});

			const list = await listPendingInvitations(ctx, { projectId });
			list.sort((a, b) => a.email.localeCompare(b.email));
			expect(list.map((i) => [i.email, i.projects.map((p) => p.name), i.teams])).toEqual([
				['both@example.com', ['Acme'], [{ id: teamId, name: '開発チーム' }]],
				['team@example.com', [], [{ id: teamId, name: '開発チーム' }]]
			]);
		});
	});
});
