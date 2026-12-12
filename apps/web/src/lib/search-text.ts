/**
 * 一覧の絞り込みで比べる形にする。全角・半角（NFKC）と大文字・小文字の違い、空白（全角・半角、前後と途中）を無視する。
 * 「開発花子」で「開発 花子」が、「ｔａｎａｋａ」で「Tanaka@example.com」が見つかる
 */
export function searchKey(text: string): string {
	return text.normalize('NFKC').toLowerCase().replace(/\s/g, '');
}

/** texts のどれかが query を含むか。query が空なら常に真 */
export function matchesSearch(query: string, ...texts: string[]): boolean {
	const q = searchKey(query);
	return q === '' || texts.some((t) => searchKey(t).includes(q));
}
