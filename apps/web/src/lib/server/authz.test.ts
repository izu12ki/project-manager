import { describe, expect, it } from 'vitest';
import {
	authorizeHeavy,
	authorizeHeavyRole,
	can,
	canHeavy,
	DEFAULT_HEAVY_OPS_POLICY,
	isAllowedAuthRequest,
	type Action,
	type Actor,
	type HeavyOp,
	type HeavyOpsPolicy
} from './authz';
import { AppError } from './errors';

const admin: Actor = { id: 'a', name: 'A', email: 'a@x', role: 'admin' };
const member: Actor = { id: 'm', name: 'M', email: 'm@x', role: 'member' };
const guest: Actor = { id: 'g', name: 'G', email: 'g@x', role: 'guest' };
const viewer: Actor = { id: 'v', name: 'V', email: 'v@x', role: 'viewer' };

// [action, resource, admin, member, guest, viewer]
const table: [Action, Parameters<typeof can>[2], boolean, boolean, boolean, boolean][] = [
	['user:manage', {}, true, false, false, false],
	['project:manage', {}, true, false, false, false],
	['settings:manage', {}, true, false, false, false],
	['issue:create', {}, true, true, true, false],
	['comment:create', {}, true, true, true, false],
	['issue:edit', { reporterId: 'x' }, true, true, true, false],
	['issue:edit', { reporterId: 'g' }, true, true, true, false],
	['issue:changeStatus', {}, true, true, true, false],
	['issue:changeStatus', { reporterId: 'x' }, true, true, true, false],
	['issue:assign', {}, true, true, true, false],
	['issue:delete', {}, true, true, false, false],
	['comment:modify', { authorId: 'x' }, true, false, false, false],
	['comment:modify', { authorId: 'm' }, true, true, false, false],
	['comment:modify', { authorId: 'g' }, true, false, true, false],
	['attachment:create', {}, true, true, true, false],
	['attachment:delete', { uploaderId: 'x' }, true, false, false, false],
	['attachment:delete', { uploaderId: 'm' }, true, true, false, false],
	['attachment:delete', { uploaderId: 'g' }, true, false, true, false],
	['account:modify', {}, true, true, true, false],
	['notification:read', {}, true, true, true, false],
	['comment:modify', { authorId: 'v' }, true, false, false, false],
	['attachment:delete', { uploaderId: 'v' }, true, false, false, false],
	['emoji:delete', { creatorId: 'v' }, true, false, false, false]
];

describe('can', () => {
	it.each(table)('%s %j → admin=%s member=%s guest=%s viewer=%s', (action, res, a, m, g, v) => {
		expect(can(admin, action, res)).toBe(a);
		expect(can(member, action, res)).toBe(m);
		expect(can(guest, action, res)).toBe(g);
		expect(can(viewer, action, res)).toBe(v);
	});
});

describe('canHeavy', () => {
	const ops: HeavyOp[] = ['api', 'export', 'bulkEdit'];
	const only = (min: 'admin' | 'member' | 'guest'): HeavyOpsPolicy => ({
		api: min,
		export: min,
		bulkEdit: min
	});

	it('管理者はどの設定でも使える', () => {
		for (const op of ops) expect(canHeavy(admin, op, only('admin'))).toBe(true);
	});

	it('閲覧者はどの設定でも使えない', () => {
		for (const op of ops) expect(canHeavy(viewer, op, only('guest'))).toBe(false);
	});

	it('既定値は今までと同じ（CSV 出力だけメンバー以上）', () => {
		const p = DEFAULT_HEAVY_OPS_POLICY;
		expect(p).toEqual({ api: 'guest', export: 'member', bulkEdit: 'guest' });
		for (const op of ops) expect(canHeavy(member, op, p)).toBe(true);
		expect(canHeavy(guest, 'export', p)).toBe(false);
		expect(canHeavy(guest, 'api', p)).toBe(true);
		expect(canHeavy(guest, 'bulkEdit', p)).toBe(true);
	});

	it('CSV 出力は guest が保存されていてもゲストには広げない', () => {
		expect(canHeavy(guest, 'export', only('guest'))).toBe(false);
		expect(canHeavy(member, 'export', only('guest'))).toBe(true);
	});

	it('最低ロールより下のロールは使えない', () => {
		const p: HeavyOpsPolicy = { ...DEFAULT_HEAVY_OPS_POLICY, api: 'member' };
		expect(canHeavy(guest, 'api', p)).toBe(false);
		expect(canHeavy(member, 'api', p)).toBe(true);
		expect(canHeavy(member, 'api', { ...p, api: 'admin' })).toBe(false);
	});

	const codeOf = (fn: () => void) => {
		try {
			fn();
		} catch (e) {
			expect(e).toBeInstanceOf(AppError);
			return (e as AppError).code;
		}
		return null;
	};

	it('authorizeHeavy は設定で外れたロールを restricted（理由を画面に出す）、設定によらず使えないロールを forbidden にする', () => {
		expect(codeOf(() => authorizeHeavy(guest, 'bulkEdit', only('member')))).toBe('restricted');
		expect(codeOf(() => authorizeHeavy(member, 'export', only('admin')))).toBe('restricted');
		expect(codeOf(() => authorizeHeavy(viewer, 'bulkEdit', only('guest')))).toBe('forbidden');
		expect(codeOf(() => authorizeHeavy(guest, 'export', only('guest')))).toBe('forbidden');
		expect(codeOf(() => authorizeHeavy(member, 'bulkEdit', only('member')))).toBeNull();
	});

	it('authorizeHeavyRole は設定を読まずに、設定によらず使えないロール（閲覧者・ゲストの CSV 出力）だけを forbidden にする', () => {
		for (const op of ops) expect(codeOf(() => authorizeHeavyRole(viewer, op))).toBe('forbidden');
		expect(codeOf(() => authorizeHeavyRole(guest, 'export'))).toBe('forbidden');
		expect(codeOf(() => authorizeHeavyRole(guest, 'bulkEdit'))).toBeNull();
		expect(codeOf(() => authorizeHeavyRole(guest, 'api'))).toBeNull();
		for (const op of ops) expect(codeOf(() => authorizeHeavyRole(member, op))).toBeNull();
	});
});

describe('isAllowedAuthRequest', () => {
	// アプリは better-auth をサーバー側（auth.api.*）からだけ呼ぶ。HTTP で通すのは再設定メールのリンクだけ
	it.each([
		['GET', '/api/auth/reset-password/abc123'],
		['HEAD', '/api/auth/reset-password/abc123']
	])('%s %s（パスワード再設定メールのリンク）は通す', (method, path) => {
		expect(isAllowedAuthRequest(method, path)).toBe(true);
	});

	it.each([
		// ログアウト後の古い Cookie（5 分のキャッシュ）でも表示名を変えられないこと
		['POST', '/api/auth/update-user'],
		['POST', '/api/auth/change-password'],
		['POST', '/api/auth/change-email'],
		['POST', '/api/auth/revoke-sessions'],
		['POST', '/api/auth/revoke-other-sessions'],
		['POST', '/api/auth/sign-in/email'],
		['POST', '/api/auth/sign-out'],
		['POST', '/api/auth/reset-password'],
		['POST', '/api/auth/request-password-reset'],
		// 共用アカウントのセッション一覧（他の利用者の IP）を見せない
		['GET', '/api/auth/list-sessions'],
		['GET', '/api/auth/get-session'],
		['GET', '/api/auth/reset-password/abc/extra'],
		['GET', '/api/auth/reset-password/'],
		['OPTIONS', '/api/auth/update-user']
	])('%s %s は拒否する', (method, path) => {
		expect(isAllowedAuthRequest(method, path)).toBe(false);
	});

	it('/api/auth/ 以外のパスは対象外', () => {
		expect(isAllowedAuthRequest('POST', '/projects/ACME/attachments')).toBe(true);
		expect(isAllowedAuthRequest('POST', '/api/v1/projects/ACME/issues')).toBe(true);
	});
});
