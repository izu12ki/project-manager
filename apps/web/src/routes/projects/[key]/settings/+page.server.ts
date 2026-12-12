import { error, redirect } from '@sveltejs/kit';
import { appContext } from '#lib/server/context.ts';
import { handleAction, handleLoad } from '#lib/server/errors.ts';
import {
	createCustomField,
	deleteCustomField,
	moveCustomField,
	updateCustomField
} from '#lib/server/services/custom-fields.ts';
import {
	createInvitation,
	reissueInvitation,
	revokeInvitation
} from '#lib/server/services/invitations.ts';
import {
	createCategory,
	createIssueType,
	createMilestone,
	createStatus,
	deleteCategory,
	deleteIssueType,
	deleteMilestone,
	deleteStatus,
	moveIssueType,
	moveStatus,
	setMilestoneCompleted,
	updateCategory,
	updateIssueType,
	updateMilestone,
	updateStatus
} from '#lib/server/services/issue-fields.ts';
import {
	addMembers,
	removeMember,
	requireProject,
	setProjectArchived,
	updateProject
} from '#lib/server/services/projects.ts';
import { removeProjectIconImage, setProjectIconImage } from '#lib/server/services/project-icons.ts';
import { getProjectSettingsRows } from '#lib/server/services/project-settings.ts';
import { addProjectTeams, removeProjectTeam } from '#lib/server/services/teams.ts';
import {
	createWebhook,
	deleteWebhook,
	regenerateWebhookSecret,
	testWebhook,
	updateWebhook
} from '#lib/server/services/webhooks.ts';
import { formObject } from '#lib/server/validation.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const ctx = appContext(locals);
	if (ctx.actor.role !== 'admin') error(404, 'Not found');
	return handleLoad(async () => {
		const {
			members,
			users,
			invitations,
			issueTypes,
			categories,
			milestones,
			customFields,
			webhooks,
			projectTeams,
			memberTeams,
			allTeams
		} = await getProjectSettingsRows(ctx, params.key);
		// 個人として追加できる人。チーム経由でだけ参加している人も選べる（個人としても追加すると、チームから外れても残る）
		const direct = new Set(members.filter((m) => m.direct).map((m) => m.id));
		const viaTeam = new Set(members.filter((m) => !m.direct).map((m) => m.id));
		const candidates = users
			.filter((u) => !u.disabledAt && u.role !== 'admin' && !direct.has(u.id))
			.map((u) => ({
				id: u.id,
				name: u.name,
				email: u.email,
				role: u.role,
				note: viaTeam.has(u.id) ? 'チーム経由で参加中' : undefined
			}))
			.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
		const teamIds = new Set(projectTeams.map((t) => t.id));
		return {
			members,
			candidates,
			projectTeams,
			memberTeams,
			/** 追加できるチーム（まだ入っていないもの） */
			teamCandidates: allTeams.filter((t) => !teamIds.has(t.id)),
			hasTeams: allTeams.length > 0,
			invitations,
			issueTypes,
			categories,
			milestones,
			customFields,
			webhooks
		};
	});
};

const idOf = async (request: Request) => String((await request.formData()).get('id') ?? '');
/** Webhook のフォーム。送る出来事はチェックボックスなので、同じ名前の値をすべて集める（formObject は 1 つしか残さない） */
const webhookOf = async (request: Request) => {
	const fd = await request.formData();
	const { id = '', ...rest } = formObject(fd);
	return { id, input: { ...rest, events: fd.getAll('events').map(String) } };
};
/** カスタム属性のフォーム。出す種別と選択肢は同じ名前が並ぶので getAll で集める（名前が空の選択肢は捨てる） */
const customFieldOf = async (request: Request) => {
	const fd = await request.formData();
	const { id = '', ...rest } = formObject(fd);
	const itemIds = fd.getAll('itemId').map(String);
	const items = fd
		.getAll('itemName')
		.map((name, i) => ({ id: itemIds[i] || undefined, name: String(name) }))
		.filter((it) => it.name.trim() !== '');
	return {
		id,
		input: { ...rest, issueTypeIds: fd.getAll('issueTypeIds').map(String), items }
	};
};
const moveOf = async (request: Request) => {
	const fd = await request.formData();
	return {
		id: String(fd.get('id') ?? ''),
		dir: fd.get('dir') === 'up' ? (-1 as const) : (1 as const)
	};
};

export const actions: Actions = {
	update: async ({ request, locals, params }) => {
		const input = formObject(await request.formData());
		return handleAction(async () => {
			const { key } = await updateProject(appContext(locals), params.key, input);
			if (key !== params.key) redirect(303, `/projects/${key}/settings`);
			return { saved: true };
		});
	},
	setIconImage: async ({ request, locals, params }) => {
		const file = (await request.formData()).get('image');
		return handleAction(async () => {
			await setProjectIconImage(appContext(locals), params.key, file);
			return { saved: true };
		});
	},
	removeIconImage: async ({ locals, params }) => {
		return handleAction(async () => {
			await removeProjectIconImage(appContext(locals), params.key);
			return { saved: true };
		});
	},
	archive: async ({ request, locals, params }) => {
		const archived = (await request.formData()).get('archived') === 'true';
		return handleAction(async () => {
			await setProjectArchived(appContext(locals), params.key, archived);
		});
	},
	addMembers: async ({ request, locals, params }) => {
		const ids = (await request.formData()).getAll('id').map(String);
		return handleAction(async () => {
			await addMembers(appContext(locals), params.key, ids);
		});
	},
	removeMember: async ({ request, locals, params }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			await removeMember(appContext(locals), params.key, id);
		});
	},
	addTeams: async ({ request, locals, params }) => {
		const ids = (await request.formData()).getAll('id').map(String);
		return handleAction(async () => {
			await addProjectTeams(appContext(locals), params.key, ids);
		});
	},
	removeTeam: async ({ request, locals, params }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			await removeProjectTeam(appContext(locals), params.key, id);
		});
	},
	inviteGuest: async ({ request, locals, params }) => {
		const fd = await request.formData();
		const email = String(fd.get('email') ?? '');
		// プロジェクト設定から招待できるのはゲストと閲覧者だけ
		const role = fd.get('role') === 'viewer' ? 'viewer' : 'guest';
		return handleAction(async () => {
			const ctx = appContext(locals);
			const p = await requireProject(ctx, params.key);
			const { url, mailError } = await createInvitation(ctx, { email, role, projectIds: [p.id] });
			return { inviteUrl: url, mailError };
		});
	},
	reissue: async ({ request, locals }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			const { url } = await reissueInvitation(appContext(locals), id);
			return { inviteUrl: url };
		});
	},
	addStatus: async ({ request, locals, params }) => {
		const input = formObject(await request.formData());
		return handleAction(async () => {
			await createStatus(appContext(locals), params.key, input);
		});
	},
	updateStatus: async ({ request, locals, params }) => {
		const { id = '', ...input } = formObject(await request.formData());
		return handleAction(async () => {
			await updateStatus(appContext(locals), params.key, id, input);
		});
	},
	deleteStatus: async ({ request, locals, params }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			await deleteStatus(appContext(locals), params.key, id);
		});
	},
	moveStatus: async ({ request, locals, params }) => {
		const { id, dir } = await moveOf(request);
		return handleAction(async () => {
			await moveStatus(appContext(locals), params.key, id, dir);
		});
	},
	addIssueType: async ({ request, locals, params }) => {
		const input = formObject(await request.formData());
		return handleAction(async () => {
			await createIssueType(appContext(locals), params.key, input);
		});
	},
	updateIssueType: async ({ request, locals, params }) => {
		const { id = '', ...input } = formObject(await request.formData());
		return handleAction(async () => {
			await updateIssueType(appContext(locals), params.key, id, input);
		});
	},
	deleteIssueType: async ({ request, locals, params }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			await deleteIssueType(appContext(locals), params.key, id);
		});
	},
	moveIssueType: async ({ request, locals, params }) => {
		const { id, dir } = await moveOf(request);
		return handleAction(async () => {
			await moveIssueType(appContext(locals), params.key, id, dir);
		});
	},
	addCustomField: async ({ request, locals, params }) => {
		const { input } = await customFieldOf(request);
		return handleAction(async () => {
			await createCustomField(appContext(locals), params.key, input);
		});
	},
	updateCustomField: async ({ request, locals, params }) => {
		const { id, input } = await customFieldOf(request);
		return handleAction(async () => {
			await updateCustomField(appContext(locals), params.key, id, input);
		});
	},
	deleteCustomField: async ({ request, locals, params }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			await deleteCustomField(appContext(locals), params.key, id);
		});
	},
	moveCustomField: async ({ request, locals, params }) => {
		const { id, dir } = await moveOf(request);
		return handleAction(async () => {
			await moveCustomField(appContext(locals), params.key, id, dir);
		});
	},
	addCategory: async ({ request, locals, params }) => {
		const input = formObject(await request.formData());
		return handleAction(async () => {
			await createCategory(appContext(locals), params.key, input);
		});
	},
	updateCategory: async ({ request, locals, params }) => {
		const { id = '', ...input } = formObject(await request.formData());
		return handleAction(async () => {
			await updateCategory(appContext(locals), params.key, id, input);
		});
	},
	deleteCategory: async ({ request, locals, params }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			await deleteCategory(appContext(locals), params.key, id);
		});
	},
	addMilestone: async ({ request, locals, params }) => {
		const input = formObject(await request.formData());
		return handleAction(async () => {
			await createMilestone(appContext(locals), params.key, input);
		});
	},
	updateMilestone: async ({ request, locals, params }) => {
		const { id = '', ...input } = formObject(await request.formData());
		return handleAction(async () => {
			await updateMilestone(appContext(locals), params.key, id, input);
		});
	},
	completeMilestone: async ({ request, locals, params }) => {
		const fd = await request.formData();
		const id = String(fd.get('id') ?? '');
		const completed = fd.get('completed') === 'true';
		return handleAction(async () => {
			await setMilestoneCompleted(appContext(locals), params.key, id, completed);
		});
	},
	deleteMilestone: async ({ request, locals, params }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			await deleteMilestone(appContext(locals), params.key, id);
		});
	},
	addWebhook: async ({ request, locals, params }) => {
		const { input } = await webhookOf(request);
		return handleAction(async () => {
			await createWebhook(appContext(locals), params.key, input);
		});
	},
	updateWebhook: async ({ request, locals, params }) => {
		const { id, input } = await webhookOf(request);
		return handleAction(async () => {
			await updateWebhook(appContext(locals), params.key, id, input);
		});
	},
	deleteWebhook: async ({ request, locals, params }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			await deleteWebhook(appContext(locals), params.key, id);
		});
	},
	regenerateWebhookSecret: async ({ request, locals, params }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			await regenerateWebhookSecret(appContext(locals), params.key, id);
		});
	},
	testWebhook: async ({ request, locals, params }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			const result = await testWebhook(appContext(locals), params.key, id);
			return { webhookTest: { id, result } };
		});
	},
	revoke: async ({ request, locals }) => {
		const id = await idOf(request);
		return handleAction(async () => {
			await revokeInvitation(appContext(locals), id);
		});
	}
};
