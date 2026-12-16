import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import {
	capLinesByBytes,
	capRowsByBytes,
	fitToByteBudget,
	truncateByBytes,
	DEFAULT_CONTENT_MAX_BYTES,
} from '../../src/results/truncation.ts';

function bytes(lines: string[]): number {
	return Buffer.byteLength(lines.join('\n'), 'utf8');
}

describe('fitToByteBudget', () => {
	beforeEach(() => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '10');
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it('keeps every item when they fit together', () => {
		expect(fitToByteBudget([3, 3, 4], 0)).toEqual({ count: 3 });
	});

	it('stops before the first item that does not fit', () => {
		expect(fitToByteBudget([4, 4, 4], 0)).toEqual({ count: 2 });
	});

	it('counts the bytes between items', () => {
		expect(fitToByteBudget([3, 3, 3], 1)).toEqual({ count: 2 });
	});

	it('offers a first item larger than the whole budget for cutting', () => {
		expect(fitToByteBudget([50, 3], 1)).toEqual({ count: 0, cutTo: 10 });
	});

	it('offers the first item that costs bytes for cutting, after items that cost none', () => {
		expect(fitToByteBudget([0, 0, 50, 3], 0)).toEqual({ count: 2, cutTo: 10 });
	});

	it('leaves room for the separator before the item it offers for cutting', () => {
		expect(fitToByteBudget([0, 50], 1)).toEqual({ count: 1, cutTo: 9 });
	});

	it('leaves out an item after empty items whose separators take bytes', () => {
		expect(fitToByteBudget([0, 0, 50], 1)).toEqual({ count: 2 });
	});

	it('leaves out a later item larger than the budget once an earlier one cost bytes', () => {
		expect(fitToByteBudget([3, 0, 50], 0)).toEqual({ count: 2 });
	});
});

describe('capLinesByBytes', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it('returns every line and its byte count when the block fits', () => {
		const lines = ['alpha', 'beta'];

		const capped = capLinesByBytes(lines);

		expect(capped).toEqual({
			lines,
			returnedBytes: bytes(lines),
			totalBytes: bytes(lines),
			truncated: false,
		});
	});

	it('keeps the last line that fits whole when the cut lands on its newline', () => {
		// 'alpha\nbeta' is exactly 10 bytes, so the budget ends on the separator
		// before 'gamma' — the two complete lines before it all survive.
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '10');
		const lines = ['alpha', 'beta', 'gamma'];

		const capped = capLinesByBytes(lines);

		expect(capped.lines).toEqual(['alpha', 'beta']);
		expect(capped.returnedBytes).toBe(10);
		expect(capped.totalBytes).toBe(bytes(lines));
		expect(capped.truncated).toBe(true);
	});

	it('drops only the line the budget cuts into', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '12');
		const lines = ['alpha', 'beta', 'gamma'];

		expect(capLinesByBytes(lines).lines).toEqual(['alpha', 'beta']);
	});

	it('returns a marked, shortened first line rather than nothing', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '8');
		const lines = ['a-very-long-single-line'];

		const capped = capLinesByBytes(lines);

		expect(capped.lines).toEqual(['a-ver…']);
		expect(capped.returnedBytes).toBe(Buffer.byteLength('a-ver…', 'utf8'));
		expect(capped.totalBytes).toBe(bytes(lines));
		expect(capped.truncated).toBe(true);
	});

	it('shortens an oversized first line even when more lines follow', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '8');
		const lines = ['a-very-long-single-line', 'beta'];

		expect(capLinesByBytes(lines).lines).toEqual(['a-ver…']);
	});

	it('shortens a line larger than the budget after an empty first line', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '8');

		const capped = capLinesByBytes(['', 'a-very-long-single-line']);

		expect(capped.lines).toEqual(['', 'a-ve…']);
		expect(capped.returnedBytes).toBe(8);
	});

	// The row listings this feeds carry multi-byte labels as a matter of course,
	// so the one branch that cuts inside a line has to cut on a character.
	it('cuts an oversized first line on a character boundary', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '8');

		const capped = capLinesByBytes(['漢漢漢漢']);

		expect(capped.lines).toEqual(['漢…']);
		expect(capped.returnedBytes).toBeLessThanOrEqual(8);
		expect(capped.lines[0]).not.toContain('\uFFFD');
	});
});

describe('capRowsByBytes', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	// Each row is 9 bytes as JSON: {"a":"x"}.
	const rows = [{ a: 'x' }, { a: 'y' }, { a: 'z' }];

	it('returns every row and its byte count when the rows fit', () => {
		expect(capRowsByBytes(rows)).toEqual({
			rows,
			totalBytes: 29,
			truncated: false,
		});
	});

	it('keeps the whole rows that fit the budget exactly', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '19');

		expect(capRowsByBytes(rows)).toEqual({
			rows: [{ a: 'x' }, { a: 'y' }],
			totalBytes: 29,
			truncated: true,
		});
	});

	it('returns no row when the first alone exceeds the budget', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '8');

		expect(capRowsByBytes(rows)).toEqual({
			rows: [],
			totalBytes: 29,
			truncated: true,
		});
	});

	it('counts a row in bytes rather than characters', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '10');

		expect(capRowsByBytes([{ a: '漢' }]).rows).toEqual([]);
	});
});

describe('DEFAULT_CONTENT_MAX_BYTES', () => {
	it('is exported and equals 75000', () => {
		expect(DEFAULT_CONTENT_MAX_BYTES).toBe(75000);
	});
});

describe('MCP_CONTENT_MAX_BYTES env var', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it('overrides the default when set to a positive integer', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '100');
		const result = truncateByBytes('x'.repeat(500));
		expect(result.truncated).toBe(true);
		expect(result.returnedBytes).toBe(100);
		expect(result.totalBytes).toBe(500);
	});

	it('falls back to the default when set to a non-numeric value', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', 'nope');
		const result = truncateByBytes('x'.repeat(DEFAULT_CONTENT_MAX_BYTES + 1));
		expect(result.returnedBytes).toBe(DEFAULT_CONTENT_MAX_BYTES);
	});

	it('falls back to the default when set to zero or negative', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '0');
		const result = truncateByBytes('x'.repeat(DEFAULT_CONTENT_MAX_BYTES + 1));
		expect(result.returnedBytes).toBe(DEFAULT_CONTENT_MAX_BYTES);
	});

	it('falls back to the default when set to an empty string', () => {
		vi.stubEnv('MCP_CONTENT_MAX_BYTES', '');
		const result = truncateByBytes('x'.repeat(DEFAULT_CONTENT_MAX_BYTES + 1));
		expect(result.returnedBytes).toBe(DEFAULT_CONTENT_MAX_BYTES);
	});
});

describe('truncateByBytes', () => {
	it('returns the input unchanged when under the limit', () => {
		const result = truncateByBytes('hello', 100);
		expect(result.truncated).toBe(false);
		expect(result.text).toBe('hello');
		expect(result.returnedBytes).toBe(5);
		expect(result.totalBytes).toBe(5);
	});

	it('returns the input unchanged at exactly the limit', () => {
		const result = truncateByBytes('x'.repeat(100), 100);
		expect(result.truncated).toBe(false);
		expect(result.returnedBytes).toBe(100);
		expect(result.totalBytes).toBe(100);
	});

	it('truncates when the input exceeds the limit', () => {
		const input = 'x'.repeat(200);
		const result = truncateByBytes(input, 100);
		expect(result.truncated).toBe(true);
		expect(result.returnedBytes).toBe(100);
		expect(result.totalBytes).toBe(200);
		expect(result.text.length).toBe(100);
	});

	it('defaults to DEFAULT_CONTENT_MAX_BYTES when no limit is passed', () => {
		const input = 'x'.repeat(DEFAULT_CONTENT_MAX_BYTES + 1);
		const result = truncateByBytes(input);
		expect(result.truncated).toBe(true);
		expect(result.returnedBytes).toBe(DEFAULT_CONTENT_MAX_BYTES);
		expect(result.totalBytes).toBe(DEFAULT_CONTENT_MAX_BYTES + 1);
	});

	it('cuts back to a character boundary when the limit lands mid-sequence', () => {
		// '漢' is 3 bytes in UTF-8, so a 100-byte cut falls inside the first one.
		const input = 'x'.repeat(99) + '漢漢';
		const result = truncateByBytes(input, 100);
		expect(result.truncated).toBe(true);
		expect(result.totalBytes).toBe(99 + 6);
		expect(result.text).toBe('x'.repeat(99));
		expect(result.returnedBytes).toBe(99);
	});

	// A caller may write the returned text back to the wiki, so it must contain
	// nothing the page did not.
	it('returns a byte-exact prefix, never a replacement character', () => {
		const input = 'x'.repeat(99) + '漢漢';
		const result = truncateByBytes(input, 100);
		expect(input.startsWith(result.text)).toBe(true);
		expect(result.text).not.toContain('\uFFFD');
	});

	it.each([98, 99, 100, 101, 102, 103])(
		'returns a prefix within the limit at maxBytes=%i',
		(maxBytes) => {
			const input = 'x'.repeat(99) + '漢漢';

			const result = truncateByBytes(input, maxBytes);

			expect(result.returnedBytes).toBeLessThanOrEqual(maxBytes);
			expect(input.startsWith(result.text)).toBe(true);
		},
	);

	it('returns nothing when the first character alone exceeds the limit', () => {
		const result = truncateByBytes('漢x', 2);
		expect(result.truncated).toBe(true);
		expect(result.text).toBe('');
		expect(result.returnedBytes).toBe(0);
	});
});
