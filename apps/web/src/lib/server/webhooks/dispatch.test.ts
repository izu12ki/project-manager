import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../authz';
import type { DB } from '../db';
import { issue, webhook, type WebhookEventKind } from '../db/schema';
import { addComment, editComment } from '../services/comments';
import { bulkCreateIssues, bulkUpdateIssues } from '../services/issue-bulk';
import { createCustomField, listCustomFields } from '../services/custom-fields';
import { createIssue, deleteIssue, moveIssue, updateIssue } from '../services/issues';
import {
	createTestBase,
	createTestDb,
	ctxOf,
	roundTrips,
	seedProject,
	seedUser
} from '../test-utils';
import { uuidv7 } from 'uuidv7';
import { dispatchWebhooks } from './dispatch';
import type { WebhookBody } from './payload';

type Post = { url: string; headers: Record<string, string>; body: WebhookBody };

describe('dispatchWebhooks', () => {
	let db: DB;
	let base: ReturnType<typeof createTestBase>;
	let admin: Actor, member: Actor;
	let acme: { id: string; key: string };
	let posts: Post[];
	let status: number;
	const as = (a: Actor) => ctxOf(base, a);
	/** レスポンスの後（waitUntil）の処理を待ってから、届いたものを見る */
	const flush = async () => {
		while (base.pending.length) await Promise.all(base.pending.splice(0));
	};
	const addHook = async (
		projectId: string,
		opts: { url?: string; secret?: string; events?: WebhookEventKind[] } = {}
	) => {
		const id = uuidv7();
		await db.insert(webhook).values({
			id,
			projectId,
			name: '受け口',
			url: opts.url ?? 'https://hooks.example.com/a',
			secret: opts.secret ?? 's',
			events: opts.events ?? ['created', 'updated', 'commented', 'deleted'],
			createdBy: admin.id
		});
		return id;
	};
	const idOf = async (number: number) =>
		(
			await db
				.select({ id: issue.id })
				.from(issue)
				.where(and(eq(issue.projectId, acme.id), eq(issue.number, number)))
		)[0].id;
	/** 準備の課題を作り、その分の送信を捨てる */
	const seedIssues = async (...titles: string[]) => {
		for (const title of titles) await createIssue(as(member), 'ACME', { title });
		await flush();
		posts.length = 0;
	};

	beforeEach(async () => {
		db = await createTestDb();
		posts = [];
		status = 200;
		base = createTestBase(db, {
			fetch: async (input, init) => {
				posts.push({
					url: String(input),
					headers: Object.fromEntries(new Headers(init?.headers).entries()),
					body: JSON.parse(String(init?.body))
				});
				return new Response('ok', { status });
			}
		});
		admin = await seedUser(db, 'admin');
		member = await seedUser(db, 'member');
		acme = await seedProject(db, { key: 'ACME', members: [member] });
		await addHook(acme.id);
	});

	it('起票で issue_created を 1 通', async () => {
		await createIssue(as(member), 'ACME', { title: '新規' });
		await flush();
		expect(posts).toHaveLength(1);
		const [p] = posts;
		expect(p.url).toBe('https://hooks.example.com/a');
		expect(p.headers['x-pm-event']).toBe('issue_created');
		expect(p.body).toMatchObject({
			event: 'issue_created',
			project: { key: 'ACME', name: 'Acme', url: 'http://localhost:5173/projects/ACME' },
			actor: { id: member.id, name: member.name },
			issue: {
				key: 'ACME-1',
				title: '新規',
				description: '',
				url: 'http://localhost:5173/projects/ACME/issues/1'
			}
		});
		expect(p.headers['x-pm-delivery']).toBe(p.body.id);
		expect(p.body).not.toHaveProperty('changes');
	});

	it('保存で issue_updated と changes', async () => {
		await seedIssues('新規');
		await updateIssue(as(member), 'ACME', 1, { title: '変更' });
		await flush();
		expect(posts).toHaveLength(1);
		expect(posts[0].body).toMatchObject({
			event: 'issue_updated',
			issue: { key: 'ACME-1', title: '変更' },
			changes: [{ field: 'title', from: '新規', to: '変更' }]
		});
	});

	it('予定・実績時間の変更も issue_updated。本文の課題に estimatedHours・actualHours', async () => {
		await seedIssues('新規');
		await updateIssue(as(member), 'ACME', 1, { estimatedHours: '4' });
		await flush();
		expect(posts).toHaveLength(1);
		expect(posts[0].body).toMatchObject({
			event: 'issue_updated',
			issue: { key: 'ACME-1', estimatedHours: 4, actualHours: null },
			changes: [{ field: 'estimatedHours', from: null, to: '4 時間' }]
		});
	});

	it('カスタム属性の変更も issue_updated。本文の課題に customFields、changes に customField', async () => {
		await createCustomField(as(admin), 'ACME', { name: '環境', type: 'text' });
		const [env] = await listCustomFields(as(admin), 'ACME');
		await seedIssues('新規', '二件目');
		await updateIssue(as(member), 'ACME', 1, { customFields: { [env.id]: 'prod' } });
		await flush();
		expect(posts).toHaveLength(1);
		expect(posts[0].body).toMatchObject({
			event: 'issue_updated',
			issue: { key: 'ACME-1', customFields: { [env.id]: 'prod' } },
			changes: [
				{ field: 'customField', customFieldId: env.id, label: '環境', from: null, to: 'prod' }
			]
		});
		posts.length = 0;
		await bulkUpdateIssues(
			as(admin),
			'ACME',
			{ items: [{ number: 2, customFields: { [env.id]: 'dev' } }] },
			{ dryRun: false }
		);
		await flush();
		expect(posts[0].body.items?.[0].issue).toMatchObject({ customFields: { [env.id]: 'dev' } });
	});

	it('何も変わらない保存では送らない', async () => {
		await seedIssues('新規');
		await updateIssue(as(member), 'ACME', 1, { title: '新規' });
		await flush();
		expect(posts).toEqual([]);
	});

	it('同じ列の中の並べ替えでは送らない', async () => {
		await seedIssues('x', 'y');
		await moveIssue(as(member), 'ACME', {
			issueId: await idOf(1),
			status: 'todo',
			beforeId: await idOf(2)
		});
		await flush();
		expect(posts).toEqual([]);
	});

	it('列をまたぐ移動で issue_updated', async () => {
		await seedIssues('x');
		await moveIssue(as(member), 'ACME', { issueId: await idOf(1), status: 'in_progress' });
		await flush();
		expect(posts).toHaveLength(1);
		expect(posts[0].body.event).toBe('issue_updated');
		expect(posts[0].body.issue?.status).toBe('in_progress');
		expect(posts[0].body.changes?.map((c) => c.field)).toEqual(['status']);
	});

	it('コメントで issue_commented', async () => {
		await seedIssues('x');
		const { id } = await addComment(as(member), 'ACME', 1, { body: 'こんにちは' });
		await flush();
		expect(posts).toHaveLength(1);
		expect(posts[0].body).toMatchObject({
			event: 'issue_commented',
			issue: { key: 'ACME-1' },
			comment: {
				id,
				body: 'こんにちは',
				author: { id: member.id, name: member.name },
				url: `http://localhost:5173/projects/ACME/issues/1#comment-${id}`
			}
		});
	});

	it('コメントの編集では送らない', async () => {
		await seedIssues('x');
		const { id } = await addComment(as(member), 'ACME', 1, { body: 'a' });
		await flush();
		posts.length = 0;
		await editComment(as(member), 'ACME', 1, id, { body: 'b' });
		await flush();
		expect(posts).toEqual([]);
	});

	it('削除で issue_deleted', async () => {
		await seedIssues('x');
		await deleteIssue(as(member), 'ACME', 1);
		await flush();
		expect(posts).toHaveLength(1);
		expect(posts[0].body).toMatchObject({
			event: 'issue_deleted',
			issue: { key: 'ACME-1', title: 'x' }
		});
	});

	it('一括の起票は 1 通にまとめる', async () => {
		await bulkCreateIssues(
			as(admin),
			'ACME',
			{ items: [{ title: 'A', description: '本文' }, { title: 'B' }, { title: 'C' }] },
			{ dryRun: false }
		);
		await flush();
		expect(posts).toHaveLength(1);
		const { body } = posts[0];
		expect(body.event).toBe('issues_bulk_created');
		expect(body.issues?.map((i) => i.key)).toEqual(['ACME-1', 'ACME-2', 'ACME-3']);
		for (const i of body.issues ?? []) expect(i).not.toHaveProperty('description');
		expect(body).not.toHaveProperty('issue');
	});

	it('1 件の更新の Webhook は本文の前後の全文を送る', async () => {
		await seedIssues('x');
		await updateIssue(as(member), 'ACME', 1, { description: '本文' });
		await flush();
		expect(posts).toHaveLength(1);
		expect(posts[0].body.event).toBe('issue_updated');
		expect(posts[0].body.changes).toContainEqual({ field: 'description', from: '', to: '本文' });
	});

	it('一括の本文に description の全文を入れない', async () => {
		await seedIssues('x', 'y');
		await bulkUpdateIssues(
			as(admin),
			'ACME',
			{
				items: [
					{ number: 1, description: '長い本文 1' },
					{ number: 2, description: '長い本文 2', title: 'Y' }
				]
			},
			{ dryRun: false }
		);
		await flush();
		expect(posts).toHaveLength(1);
		const { body } = posts[0];
		expect(body.event).toBe('issues_bulk_updated');
		expect(body.items).toHaveLength(2);
		for (const it of body.items ?? []) {
			expect(it.issue).not.toHaveProperty('description');
			expect(it.changes).toContainEqual({ field: 'description', from: null, to: null });
		}
		expect(body.items?.[1].changes).toContainEqual({ field: 'title', from: 'y', to: 'Y' });
		expect(JSON.stringify(body)).not.toContain('長い本文');
	});

	describe('一括更新のコメント（画面のまとめて操作）', () => {
		const createdAt = new Date('2026-11-30T03:04:05.000Z');
		const trigger = async (withComment: boolean) => ({
			kind: 'issues_bulk_updated' as const,
			items: [
				{
					issueId: await idOf(1),
					changes: [{ field: 'title' as const, from: 'x', to: 'X' }],
					...(withComment ? { commentId: 'c-1' } : {})
				},
				{ issueId: await idOf(2), changes: [], ...(withComment ? { commentId: 'c-2' } : {}) }
			],
			...(withComment ? { comment: { body: 'リリース済み', createdAt } } : {})
		});

		it('コメントは本文に 1 回、課題ごとに ID と URL', async () => {
			await seedIssues('x', 'y');
			dispatchWebhooks(as(admin), { id: acme.id, key: 'ACME', name: 'Acme' }, await trigger(true));
			await flush();
			expect(posts).toHaveLength(1);
			const { body } = posts[0];
			expect(body.event).toBe('issues_bulk_updated');
			expect(body.comment).toEqual({
				author: { id: admin.id, name: admin.name },
				body: 'リリース済み',
				createdAt: '2026-11-30T03:04:05.000Z'
			});
			expect(body.items?.map((i) => i.comment)).toEqual([
				{ id: 'c-1', url: `${body.items![0].issue.url}#comment-c-1` },
				{ id: 'c-2', url: `${body.items![1].issue.url}#comment-c-2` }
			]);
			expect(body.items?.[1].changes).toEqual([]);
		});

		it('コメント付きは「コメント」だけを選んだ webhook にも送り、コメントなしは送らない', async () => {
			await seedIssues('x', 'y');
			await db.delete(webhook);
			await addHook(acme.id, { events: ['commented'] });
			const p = { id: acme.id, key: 'ACME', name: 'Acme' };
			dispatchWebhooks(as(admin), p, await trigger(false));
			await flush();
			expect(posts).toEqual([]);
			dispatchWebhooks(as(admin), p, await trigger(true));
			await flush();
			expect(posts).toHaveLength(1);
		});
	});

	it('選んでいない出来事は送らない', async () => {
		await db.delete(webhook);
		await addHook(acme.id, { events: ['commented'] });
		await createIssue(as(member), 'ACME', { title: 'x' });
		await updateIssue(as(member), 'ACME', 1, { title: 'y' });
		await flush();
		expect(posts).toEqual([]);
	});

	it('ほかのプロジェクトの webhook には送らない', async () => {
		const beta = await seedProject(db, { key: 'BETA', members: [member] });
		await addHook(beta.id, { url: 'https://hooks.example.com/beta' });
		await createIssue(as(member), 'ACME', { title: 'x' });
		await flush();
		expect(posts.map((p) => p.url)).toEqual(['https://hooks.example.com/a']);
	});

	it('1 件の出来事は、webhook と課題を 1 往復で読んで送る', async () => {
		await seedIssues('x');
		const before = roundTrips(db);
		dispatchWebhooks(
			as(member),
			{ ...acme, name: 'Acme' },
			{
				kind: 'issue_updated',
				number: 1,
				changes: [{ field: 'title', from: 'w', to: 'x' }]
			}
		);
		await flush();
		// 読み取り 1 往復。成功が続く間は失敗の記録も書かない
		expect(roundTrips(db) - before).toBe(1);
		expect(posts).toHaveLength(1);
		expect(posts[0].body.issue).toMatchObject({ key: 'ACME-1', title: 'x', description: '' });
	});

	it('webhook がなければ 1 往復だけで送らない', async () => {
		await seedIssues('x');
		await db.delete(webhook);
		// webhook の読み取りは呼んだ時点で始まるので、保存を挟まずに直接呼んで数える
		const before = roundTrips(db);
		dispatchWebhooks(
			as(member),
			{ ...acme, name: 'Acme' },
			{
				kind: 'issue_updated',
				number: 1,
				changes: [{ field: 'title', from: 'x', to: 'y' }]
			}
		);
		await flush();
		expect(roundTrips(db) - before).toBe(1);
		expect(posts).toEqual([]);
	});

	it('送信に失敗しても保存は成功し、失敗が残る', async () => {
		await seedIssues('x');
		status = 500;
		await expect(updateIssue(as(member), 'ACME', 1, { title: 'y' })).resolves.toEqual(['title']);
		await flush();
		const [w] = await db.select().from(webhook);
		expect(w.lastError).toBe('HTTP 500');
	});

	it('2 本の webhook に同じ id、別々の署名', async () => {
		await addHook(acme.id, { url: 'https://hooks.example.com/b', secret: 'other' });
		await createIssue(as(member), 'ACME', { title: 'x' });
		await flush();
		expect(posts).toHaveLength(2);
		const [a, b] = posts;
		expect(a.headers['x-pm-delivery']).toBe(b.headers['x-pm-delivery']);
		expect(a.headers['x-pm-signature-256']).not.toBe(b.headers['x-pm-signature-256']);
	});
});
