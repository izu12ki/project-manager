import { describe, expect, it } from 'vitest';
import { loginUrlFor } from './login-url';

describe('loginUrlFor', () => {
	it('今のパスとクエリを redirectTo に入れる', () => {
		expect(loginUrlFor({ pathname: '/projects/ACME', search: '' })).toBe(
			'/login?redirectTo=%2Fprojects%2FACME'
		);
		expect(loginUrlFor({ pathname: '/projects/ACME/board', search: '?q=a&b=1' })).toBe(
			'/login?redirectTo=%2Fprojects%2FACME%2Fboard%3Fq%3Da%26b%3D1'
		);
	});
});
