import * as v from 'valibot';
import { query } from '$app/server';
import { attachmentUrl, isSafeImage } from '#lib/attachment-rules.ts';
import { remoteContext, runQuery } from '#lib/server/remote-helpers.ts';
import { getAttachmentInfo } from '#lib/server/services/attachments.ts';

// URL のキーは見ない（キーを変える前に貼ったリンクも開けるように）。ID だけで引く
export const getAttachment = query(v.object({ id: v.string() }), ({ id }) => {
	const ctx = remoteContext();
	return runQuery(async () => {
		const info = await getAttachmentInfo(ctx, id);
		return {
			filename: info.filename,
			size: info.size,
			isImage: isSafeImage(info.contentType),
			// 今のキーで作る
			url: attachmentUrl(info.projectKey, id),
			issue: info.issue
		};
	});
});
