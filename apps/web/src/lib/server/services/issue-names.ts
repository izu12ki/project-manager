// 課題の種別・マイルストーン・担当者・カテゴリーの ID に、名前を付ける（カンバン・課題一覧）。
// 名前は課題ごとに引かず、同じ batch で読むプロジェクトの一覧から引く（課題ごとに引くと、1 件あたり数行〜十数行を読む）
import type { ColorName } from '#lib/labels.ts';
import type { DB } from '../db';
import { inList } from '../db/limits';
import { issueType, user } from '../db/schema';
import type { AssignableUser } from './assignable-cache';
import { cachedByKey } from './project-access';

/** 名前を付ける課題の ID の列 */
export type IssueIdRefs = {
	typeId: string | null;
	milestoneId: string | null;
	assigneeIds: string[];
	categoryIds: string[];
};

/** issueNamer が付ける名前 */
export type IssueNames = {
	typeName: string | null;
	typeColor: ColorName | null;
	milestoneName: string | null;
	assigneeNames: string[];
	categoryNames: string[];
};

/** 名前に使う、プロジェクトの種別（テンプレートは読まない） */
export const issueTypesRead = cachedByKey((db, of) =>
	db
		.select({ id: issueType.id, name: issueType.name, color: issueType.color })
		.from(issueType)
		.where(of(issueType.projectId))
);

/**
 * 課題の行に名前を付ける関数を返す。担当者は assigneeIds の順、カテゴリーはプロジェクトの並び（作成日時・ID）。
 * 一覧にない ID（削除したカテゴリー・種別・マイルストーン、存在しないユーザー）は除く（null にする）。
 * 担当者候補（無効化されていない参加者と管理者）にいない担当者（無効化した人・参加していない元管理者）だけ、
 * ユーザーの表から読む。そういう課題を出すときだけ D1 への往復が 1 回増える
 */
export async function issueNamer(
	db: DB,
	rows: IssueIdRefs[],
	known: {
		types: { id: string; name: string; color: ColorName }[];
		categories: { id: string; name: string; createdAt: Date }[];
		milestones: { id: string; name: string }[];
		users: AssignableUser[];
	}
): Promise<(row: IssueIdRefs) => IssueNames> {
	const typeOf = new Map(known.types.map((t) => [t.id, t]));
	const milestoneName = new Map(known.milestones.map((m) => [m.id, m.name]));
	const userName = new Map(known.users.map((u) => [u.id, u.name]));
	const categories = known.categories.toSorted(
		(a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1)
	);
	// カテゴリーの並びの順位。課題ごとにカテゴリーの一覧を見ると、カテゴリー数 × 課題数の CPU 時間がかかる
	// （カテゴリーの数に上限はない）。課題の持つ ID だけを順位で並べる
	const categoryRank = new Map(categories.map((c, i) => [c.id, i]));
	const unknown = [...new Set(rows.flatMap((r) => r.assigneeIds))].filter(
		(id) => !userName.has(id)
	);
	if (unknown.length > 0) {
		const found = await db
			.select({ id: user.id, name: user.name })
			.from(user)
			.where(inList(user.id, unknown));
		for (const u of found) userName.set(u.id, u.name);
	}
	return (row) => {
		const type = row.typeId ? typeOf.get(row.typeId) : undefined;
		return {
			typeName: type?.name ?? null,
			typeColor: type?.color ?? null,
			milestoneName: (row.milestoneId ? milestoneName.get(row.milestoneId) : undefined) ?? null,
			assigneeNames: row.assigneeIds.flatMap((id) => userName.get(id) ?? []),
			categoryNames: [...new Set(row.categoryIds)]
				.flatMap((id) => categoryRank.get(id) ?? [])
				.sort((a, b) => a - b)
				.map((i) => categories[i].name)
		};
	};
}
