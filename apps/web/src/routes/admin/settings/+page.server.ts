import { appContext } from '#lib/server/context.ts';
import { handleAction } from '#lib/server/errors.ts';
import { getHeavyOpsPolicy, updateHeavyOpsPolicy } from '#lib/server/services/instance-settings.ts';
import { formObject } from '#lib/server/validation.ts';
import type { Actions, PageServerLoad } from './$types';

// 管理者以外は admin/+layout.server.ts が 404 にする
export const load: PageServerLoad = async ({ locals }) => {
	return { policy: await getHeavyOpsPolicy(appContext(locals)) };
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		const input = formObject(await request.formData());
		return handleAction(async () => {
			await updateHeavyOpsPolicy(appContext(locals), input);
			return { saved: true };
		});
	}
};
