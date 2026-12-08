import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadFile, downloadUrl } from '#lib/download.ts';

describe('downloadFile', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('ファイル名を付けて保存させ、URL は 60 秒後に解放する', () => {
		vi.useFakeTimers();
		const anchor = { href: '', download: '', click: vi.fn() };
		vi.stubGlobal('document', { createElement: vi.fn(() => anchor) });
		vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
		const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		downloadFile([new Uint8Array([1, 2])], 'ACME-issues-20261129.csv', 'text/csv');
		expect(anchor).toMatchObject({ href: 'blob:x', download: 'ACME-issues-20261129.csv' });
		expect(anchor.click).toHaveBeenCalledOnce();
		// Safari はダウンロードを許可するかを尋ねている間に URL を解放されると保存に失敗する
		vi.advanceTimersByTime(59_999);
		expect(revoke).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(revoke).toHaveBeenCalledWith('blob:x');
	});

	it('downloadUrl は fetch した中身を保存させ、ok でなければ throw する', async () => {
		const anchor = { href: '', download: '', click: vi.fn() };
		vi.stubGlobal('document', { createElement: vi.fn(() => anchor) });
		vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:y');
		vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				new Response('abc', { headers: { 'content-type': 'application/octet-stream' } })
			)
			.mockResolvedValueOnce(new Response('nope', { status: 404 }));
		vi.stubGlobal('fetch', fetchMock);
		await downloadUrl('/projects/ACME/attachments/x', 'a.pdf');
		expect(fetchMock).toHaveBeenCalledWith('/projects/ACME/attachments/x', { redirect: 'manual' });
		expect(anchor).toMatchObject({ href: 'blob:y', download: 'a.pdf' });
		expect(anchor.click).toHaveBeenCalledOnce();
		await expect(downloadUrl('/projects/ACME/attachments/x', 'a.pdf')).rejects.toThrow();
		expect(anchor.click).toHaveBeenCalledOnce();
	});

	it('downloadUrl はログイン画面への転送（セッション切れ）を保存せず、ログイン画面へ移る', async () => {
		const anchor = { href: '', download: '', click: vi.fn() };
		vi.stubGlobal('document', { createElement: vi.fn(() => anchor) });
		const replace = vi.fn();
		vi.stubGlobal('location', {
			pathname: '/projects/ACME/issues/1',
			search: '?tab=files',
			replace
		});
		// redirect: 'manual' の fetch は、転送を追いかけずに opaqueredirect（ok でない）を返す
		const res = new Response(null);
		Object.defineProperty(res, 'type', { value: 'opaqueredirect' });
		Object.defineProperty(res, 'ok', { value: false });
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res));
		const settled = vi.fn();
		downloadUrl('/projects/ACME/attachments/x', 'a.pdf').then(settled, settled);
		await vi.waitFor(() =>
			expect(replace).toHaveBeenCalledWith(
				'/login?redirectTo=%2Fprojects%2FACME%2Fissues%2F1%3Ftab%3Dfiles'
			)
		);
		// 移るまで解決も失敗もしない（呼び出し元に失敗の通知を出させない）
		await new Promise((r) => setTimeout(r, 0));
		expect(settled).not.toHaveBeenCalled();
		expect(anchor.click).not.toHaveBeenCalled();
	});
});
