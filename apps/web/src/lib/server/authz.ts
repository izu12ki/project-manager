import type { HeavyOp, HeavyOpsPolicy } from '#lib/heavy-ops.ts';
import { AppError } from './errors';

export type Role = 'admin' | 'member' | 'guest' | 'viewer';

export interface Actor {
	id: string;
	name: string;
	email: string;
	role: Role;
}

export type Action =
	| 'user:manage'
	| 'project:manage'
	| 'settings:manage'
	| 'issue:create'
	| 'issue:edit'
	| 'issue:changeStatus'
	| 'issue:assign'
	| 'issue:delete'
	| 'comment:create'
	| 'comment:modify'
	| 'attachment:create'
	| 'attachment:delete'
	| 'emoji:create'
	| 'emoji:delete'
	| 'account:modify'
	| 'notification:read'
	| 'issue:watch';

// 重い操作の型・既定値は画面でも使うので #lib/heavy-ops.ts に置く
export {
	DEFAULT_HEAVY_OPS_POLICY,
	type HeavyOp,
	type HeavyOpsPolicy,
	type MinRole
} from '#lib/heavy-ops.ts';

const RANK: Record<Role, number> = { viewer: 0, guest: 1, member: 2, admin: 3 };

/**
 * 設定によらず使えない（閲覧者はどれも使えない。CSV 出力はゲストには広げない（顧客に課題とコメントをまとめて持ち出させない）。
 * guest が保存されていてもメンバー以上）
 */
function excludedRole(actor: Actor, op: HeavyOp): boolean {
	return actor.role === 'viewer' || (op === 'export' && actor.role === 'guest');
}

export function canHeavy(actor: Actor, op: HeavyOp, policy: HeavyOpsPolicy): boolean {
	return !excludedRole(actor, op) && RANK[actor.role] >= RANK[policy[op]];
}

/**
 * 設定によらず使えないロールなら forbidden（ほかの権限エラーと同じく 404 になる）。設定を読む前に呼び、
 * 使えない人の呼び出しで D1 を読まない
 */
export function authorizeHeavyRole(actor: Actor, op: HeavyOp): void {
	if (excludedRole(actor, op)) throw new AppError('forbidden', 'この操作は使えません');
}

/**
 * 使えなければ投げる。設定で外れたロールは restricted（開いたままの画面から呼ばれたとき、404 ではなく理由を出す）
 */
export function authorizeHeavy(actor: Actor, op: HeavyOp, policy: HeavyOpsPolicy): void {
	authorizeHeavyRole(actor, op);
	if (!canHeavy(actor, op, policy)) {
		throw new AppError('restricted', '管理者がこの操作を使えるロールを限っています');
	}
}

export interface Resource {
	reporterId?: string;
	authorId?: string;
	uploaderId?: string;
	creatorId?: string;
}

export function can(actor: Actor, action: Action, res: Resource = {}): boolean {
	if (actor.role === 'admin') return true;
	// 閲覧者（公開デモなど）は何も書き込めない。自分のアカウント設定も変えられない
	if (actor.role === 'viewer') return false;
	const isMember = actor.role === 'member';
	switch (action) {
		case 'user:manage':
		case 'project:manage':
		case 'settings:manage':
			return false;
		// ゲストも参加しているプロジェクトの課題は作成・編集できる（削除はメンバー以上）
		case 'issue:create':
		case 'issue:edit':
		case 'issue:changeStatus':
		case 'issue:assign':
		case 'comment:create':
		case 'attachment:create':
			return true;
		// 課題の削除とカスタム絵文字の登録はメンバー以上（ゲストは絵文字をリアクションに使うだけ）
		case 'issue:delete':
		case 'emoji:create':
			return isMember;
		case 'comment:modify':
			return res.authorId === actor.id;
		case 'attachment:delete':
			return res.uploaderId === actor.id;
		case 'emoji:delete':
			return res.creatorId === actor.id;
		// account:modify は表示名・パスワード・Slack 通知などの自分の設定。
		// notification:read は通知の既読化（閲覧者の共用アカウントでは既読にせず、次に見る人にも未読のまま残す）。
		// issue:watch は自分のウォッチとメモ（閲覧者の共用アカウントでは、メモが次に見る人に見えるので付けられない）
		case 'account:modify':
		case 'notification:read':
		case 'issue:watch':
			return true;
	}
}

/** パスワード再設定メールのリンク（better-auth が検証して /reset-password へ転送する） */
const RESET_PASSWORD_LINK = /^\/api\/auth\/reset-password\/[^/]+$/;

/**
 * better-auth の HTTP API（/api/auth/*）へのリクエストを通すか。
 * ログイン・ログアウト・パスワード変更などは、すべてアプリのフォームからサーバー側（auth.api.*）で呼ぶ。
 * HTTP で受け付けるのはパスワード再設定メールのリンクだけにする。
 * better-auth の一部の API は Cookie のキャッシュ（5 分）だけでセッションを認めるので、
 * 閲覧者の共用アカウントでログアウト後の古い Cookie を使い、表示名を変えたり、
 * セッション一覧（他の利用者の IP）を見たりできてしまう。それを入口で止める
 */
export function isAllowedAuthRequest(method: string, pathname: string): boolean {
	if (!pathname.startsWith('/api/auth/')) return true;
	return (method === 'GET' || method === 'HEAD') && RESET_PASSWORD_LINK.test(pathname);
}

export function authorize(actor: Actor, action: Action, res?: Resource): void {
	if (!can(actor, action, res)) throw new AppError('forbidden', 'この操作を行う権限がありません');
}
