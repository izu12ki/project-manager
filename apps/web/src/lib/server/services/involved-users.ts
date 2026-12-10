// 課題 1 件の書き込み（起票・保存・コメント・カンバンでの移動）で、その操作に関わる人だけを読むための部品。
// 担当者候補（参加者と管理者）を全員読むと、読む行と CPU 時間が参加者の数に比例して増える。書き込みで
// 名前や宛先が要るのは関わる人（入力の担当者・メンション、課題の報告者・担当者・コメントした人）だけなので、
// その ID を候補にして、担当者候補に当たる人だけを引く
import { and, isNull, or, sql, type Placeholder, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { DB } from '../db';
import { comment, issue, projectMember, user } from '../db/schema';
import type { ProjectCond } from './project-access';

/**
 * ID の配列（JSON 文字列）を候補にする select。配列は 1 個の変数で渡すので、要素がいくつでも
 * D1 の変数の上限（1 文 100 個）に触れない。json は cachedRead のプレースホルダーでもよい
 */
export function idsFromJson(json: string | Placeholder): SQL {
	return sql`select value from json_each(${json})`;
}

/**
 * 課題の報告者・今の担当者・コメントした人の ID を返す select（重複を含む）。
 * issueId は ID の値か、ID を 1 つ返す副問い合わせ。`in` ではなく `=` で比べる（ofProject の注意書きと同じく、
 * `in` だと SQLite が索引の順に読めないことがある）
 */
export function participantIdsSql(issueId: string | SQLWrapper): SQL {
	return sql`select ${issue.reporterId} from ${issue} where ${issue.id} = ${issueId}
		union all select j.value from ${issue}, json_each(${issue.assigneeIds}) j where ${issue.id} = ${issueId}
		union all select ${comment.authorId} from ${comment} where ${comment.issueId} = ${issueId}`;
}

/**
 * 候補（ID を返す select の並び）のうち、担当者にできる人（有効な管理者と参加者）。列と意味は
 * assignableUsersQuery と同じで、並び順は付けない。batch にも cachedRead にも入れられる。
 *
 * 読む行は候補の数に比例し、参加者の数によらない（ユーザーは主キー、参加は (プロジェクト, ユーザー) の主キーで引く）。
 * assignableUsersQuery と違い、先に ID で絞るので「管理者または参加者」を OR で書いてもユーザー表を全件読まない
 */
export function assignableAmongQuery(db: DB, of: ProjectCond, candidates: SQL[]) {
	return db
		.select({ id: user.id, name: user.name, role: user.role })
		.from(user)
		.where(
			and(
				sql`${user.id} in (${sql.join(candidates, sql` union all `)})`,
				isNull(user.disabledAt),
				or(
					sql`${user.role} = 'admin'`,
					sql`exists (select 1 from ${projectMember} where ${projectMember.userId} = ${user.id} and ${of(projectMember.projectId)})`
				)
			)
		);
}
