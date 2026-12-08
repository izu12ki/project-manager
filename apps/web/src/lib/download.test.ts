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
		expect(fetchMock).toHaveBeenCalledWith('/projects/ACME/attachments/x', { redirect: 'error' });
		expect(anchor).toMatchObject({ href: 'blob:y', download: 'a.pdf' });
		expect(anchor.click).toHaveBeenCalledOnce();
		await expect(downloadUrl('/projects/ACME/attachments/x', 'a.pdf')).rejects.toThrow();
		expect(anchor.click).toHaveBeenCalledOnce();
	});

	it('downloadUrl はリダイレクトされた応答（ログイン画面）を保存せず throw する', async () => {
		const anchor = { href: '', download: '', click: vi.fn() };
		vi.stubGlobal('document', { createElement: vi.fn(() => anchor) });
		const res = new Response('<html>login</html>');
		Object.defineProperty(res, 'redirected', { value: true });
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res));
		await expect(downloadUrl('/projects/ACME/attachments/x', 'a.pdf')).rejects.toThrow();
		expect(anchor.click).not.toHaveBeenCalled();
	});
});
