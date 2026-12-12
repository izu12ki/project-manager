import { describe, expect, it } from 'vitest';
import { matchesSearch, searchKey } from './search-text';

describe('searchKey', () => {
	it('全角・半角、大文字・小文字、空白の違いを無視する', () => {
		expect(searchKey(' Ｔａｎａｋａ　Taro ')).toBe('tanakataro');
		expect(searchKey('開発　花子')).toBe('開発花子');
	});
});

describe('matchesSearch', () => {
	it('どれかの文字が含んでいれば真。空なら常に真', () => {
		expect(matchesSearch('開発花子', '開発 花子', 'dev@example.com')).toBe(true);
		expect(matchesSearch('DEV@', '開発 花子', 'dev@example.com')).toBe(true);
		expect(matchesSearch('ops', '開発 花子', 'dev@example.com')).toBe(false);
		expect(matchesSearch('　', '開発 花子')).toBe(true);
	});
});
