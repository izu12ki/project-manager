import { describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import {
	blobBytes,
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
		// insert にそのまま渡せる形（blob の buffer モードの列は Buffer）
		expect(stored.descriptionDiff).toBeInstanceOf(Buffer);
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

	it('blobBytes は Buffer・ArrayBuffer・数値の配列を Uint8Array にそろえる', () => {
		for (const raw of [Buffer.from([1, 2, 3]), new Uint8Array([1, 2, 3]).buffer, [1, 2, 3]]) {
			const bytes = blobBytes(raw);
			expect(bytes).toBeInstanceOf(Uint8Array);
			expect([...bytes]).toEqual([1, 2, 3]);
		}
	});

	it('blobBytes は知らない形を内部エラー（AppError でない）にする', () => {
		for (const raw of ['abc', 1, { a: 1 }]) {
			let thrown: unknown;
			try {
				blobBytes(raw);
			} catch (e) {
				thrown = e;
			}
			expect(thrown).toBeInstanceOf(Error);
			expect(thrown).not.toBeInstanceOf(AppError);
		}
	});
});
