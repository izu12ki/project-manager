import { describe, expect, it } from 'vitest';
import { eventKindOf, withoutDescriptionText } from './payload';

describe('eventKindOf', () => {
	it('出来事の種類と選択の対応', () => {
		expect(eventKindOf('issue_created')).toBe('created');
		expect(eventKindOf('issues_bulk_created')).toBe('created');
		expect(eventKindOf('issue_updated')).toBe('updated');
		expect(eventKindOf('issues_bulk_updated')).toBe('updated');
		expect(eventKindOf('issue_commented')).toBe('commented');
		expect(eventKindOf('issue_deleted')).toBe('deleted');
		expect(eventKindOf('ping')).toBeNull();
	});
});

describe('withoutDescriptionText', () => {
	it('一括の本文に description の全文を入れない', () => {
		expect(
			withoutDescriptionText([
				{ field: 'description', from: '前', to: '後' },
				{ field: 'title', from: 'a', to: 'b' }
			])
		).toEqual([
			{ field: 'description', from: null, to: null },
			{ field: 'title', from: 'a', to: 'b' }
		]);
	});
});
