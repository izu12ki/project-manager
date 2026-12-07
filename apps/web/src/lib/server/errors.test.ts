import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import { AppError, handleAction, publicErrorBody } from './errors';

describe('publicErrorBody', () => {
	const GENERIC = { message: 'エラーが発生しました。時間をおいて再度お試しください' };
	it('アプリが error(400, …) で返した文言はそのまま（command の入力エラーを画面に出す）', () => {
		expect(
			publicErrorBody({ kind: 'app', error: { message: '500 件を超えています' } })
		).toBeUndefined();
	});
	it('404 の Not found と想定外のエラーは決まった文言にする', () => {
		expect(publicErrorBody({ kind: 'app', error: { message: 'Not found' } })).toEqual(GENERIC);
		expect(publicErrorBody({ kind: 'unknown', error: new Error('boom') })).toEqual(GENERIC);
		expect(
			publicErrorBody({ kind: 'framework', error: { status: 404, message: 'Not Found' } })
		).toEqual(GENERIC);
	});
});

describe('handleAction', () => {
	it('validation は 400 の fail にする', async () => {
		const r: unknown = await handleAction(async () => {
			throw new AppError('validation', 'だめ', { title: ['必須'] });
		});
		expect(isActionFailure(r) && r.status).toBe(400);
		expect(isActionFailure(r) && r.data).toEqual({ message: 'だめ', fields: { title: ['必須'] } });
	});
	it('forbidden は 404 にする（存在を隠す）', async () => {
		try {
			await handleAction(async () => {
				throw new AppError('forbidden', 'x');
			});
			expect.unreachable();
		} catch (e) {
			expect(isHttpError(e) && e.status).toBe(404);
		}
	});
	it('restricted（管理者の設定で使えない操作）は理由付きの 403 の fail にする', async () => {
		const r: unknown = await handleAction(async () => {
			throw new AppError('restricted', '管理者が限っています');
		});
		expect(isActionFailure(r) && r.status).toBe(403);
		expect(isActionFailure(r) && r.data).toEqual({ message: '管理者が限っています', fields: {} });
	});
	it('AppError 以外はそのまま投げる', async () => {
		await expect(
			handleAction(async () => {
				throw new Error('boom');
			})
		).rejects.toThrow('boom');
	});
});
