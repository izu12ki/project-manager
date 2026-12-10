import { describe, expect, it } from 'vitest';
import {
	compressDescriptionDiff,
	decompressDescriptionDiff,
	toStoredChanges
} from './description-diff';

describe('description-diff', () => {
	it('圧縮した差分は元に戻る', async () => {
		const before = Array.from(
			{ length: 100 },
			(_, i) => `これは ${i} 行目の本文です。abc def`
		).join('\n');
		const after = `${before}\n1 行足した`;
		const bytes = await compressDescriptionDiff(before, after);
		expect(bytes).toBeInstanceOf(Uint8Array);
		expect(await decompressDescriptionDiff(bytes)).toEqual({ before, after });
	});

	it('空の本文との差分も往復する', async () => {
		for (const [before, after] of [
			['', '本文'],
			['本文', '']
		]) {
			const bytes = await compressDescriptionDiff(before, after);
			expect(await decompressDescriptionDiff(bytes)).toEqual({ before, after });
		}
	});

	it('toStoredChanges は本文の前後を圧縮し、項目の from・to を null にする', async () => {
		const stored = await toStoredChanges([
			{ field: 'title', from: 'A', to: 'B' },
			{ field: 'description', from: '', to: '本文' }
		]);
		expect(stored.changes).toEqual([
			{ field: 'title', from: 'A', to: 'B' },
			{ field: 'description', from: null, to: null }
		]);
		expect(stored.descriptionDiff).toBeInstanceOf(Uint8Array);
		expect(await decompressDescriptionDiff(stored.descriptionDiff!)).toEqual({
			before: '',
			after: '本文'
		});
	});

	it('本文の変更がなければ descriptionDiff は null', async () => {
		const stored = await toStoredChanges([{ field: 'title', from: 'A', to: 'B' }]);
		expect(stored).toEqual({
			changes: [{ field: 'title', from: 'A', to: 'B' }],
			descriptionDiff: null
		});
		// すでに null の本文の項目も圧縮しない
		const nulls = await toStoredChanges([{ field: 'description', from: null, to: null }]);
		expect(nulls.descriptionDiff).toBeNull();
	});
});
