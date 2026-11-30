import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadFile } from '#lib/download.ts';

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
});
