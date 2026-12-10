import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ locals, request }) => {
	await locals.auth.api.signOut({ headers: request.headers });
	// 転送（303）にしない。fetch が /login まで取りにいき、Worker のリクエストと D1 の読み取りが 1 回増えるため。
	// Cookie を消すヘッダーは better-auth の sveltekitCookies が応答に付ける。移動は呼び出し側（logout.ts）が行う
	return new Response(null, { status: 204 });
};
