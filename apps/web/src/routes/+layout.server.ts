import { appContext } from '#lib/server/context.ts';
import { listProjects } from '#lib/server/services/projects.ts';
import { unreadCounts } from '#lib/server/services/notifications.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => {
	if (!locals.user) return { user: null, projects: [], unread: null };
	// 未読数も一緒に返す。サイドバーが別のリクエストで取りにいかなくてよいように、プロジェクト一覧と同じ
	// readBatch（D1 への 1 往復）に入れる
	const ctx = appContext(locals);
	const [projects, unread] = await Promise.all([listProjects(ctx), unreadCounts(ctx)]);
	return {
		user: locals.user,
		projects: projects.map((p) => ({
			key: p.key,
			name: p.name,
			icon: p.icon,
			iconImageId: p.iconImageId,
			color: p.color,
			archived: !!p.archivedAt
		})),
		unread
	};
};
