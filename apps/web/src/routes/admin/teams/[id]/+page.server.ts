import { redirect } from '@sveltejs/kit';
import { appContext } from '#lib/server/context.ts';
import { handleAction, handleLoad } from '#lib/server/errors.ts';
import {
	addTeamMembers,
	deleteTeam,
	getTeamDetail,
	removeTeamMember,
	renameTeam
} from '#lib/server/services/teams.ts';
import { formObject } from '#lib/server/validation.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	return handleLoad(() => getTeamDetail(appContext(locals), params.id));
};

export const actions: Actions = {
	rename: async ({ request, locals, params }) => {
		const input = formObject(await request.formData());
		return handleAction(async () => {
			await renameTeam(appContext(locals), params.id, input);
		});
	},
	delete: async ({ locals, params }) => {
		return handleAction(async () => {
			await deleteTeam(appContext(locals), params.id);
			redirect(303, '/admin/teams');
		});
	},
	addMembers: async ({ request, locals, params }) => {
		const ids = (await request.formData()).getAll('id').map(String);
		return handleAction(async () => {
			await addTeamMembers(appContext(locals), params.id, ids);
		});
	},
	removeMember: async ({ request, locals, params }) => {
		const id = String((await request.formData()).get('id') ?? '');
		return handleAction(async () => {
			await removeTeamMember(appContext(locals), params.id, id);
		});
	}
};
