export const DEFAULT_CONTENT_MAX_BYTES = 75000;

/** The response content byte budget in force, for callers that cap before rendering. */
export function contentMaxBytes(): number {
	const raw = process.env.MCP_CONTENT_MAX_BYTES;
	if (raw === undefined || raw === '') {
		return DEFAULT_CONTENT_MAX_BYTES;
	}
	const parsed = Number.parseInt(raw, 10);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		return DEFAULT_CONTENT_MAX_BYTES;
	}
	return parsed;
}

export type TruncationInfo =
	| {
			reason: 'more-available';
			returnedCount: number;
			itemNoun: string;
			toolName: string;
			continueWith: { param: string; value: string | number };
	  }
	| {
			reason: 'capped-no-continuation';
			returnedCount: number;
			limit: number;
			itemNoun: string;
			narrowHint: string;
	  }
	| {
			reason: 'content-truncated';
			returnedBytes: number;
			totalBytes: number;
			itemNoun: string;
			toolName: string;
			sections?: string[];
			remedyHint: string;
	  };

export interface TruncatedContent {
	text: string;
	truncated: boolean;
	returnedBytes: number;
	totalBytes: number;
}

export interface CappedLines {
	lines: string[];
	returnedBytes: number;
	totalBytes: number;
	truncated: boolean;
}

const ELLIPSIS = '…';
const ELLIPSIS_BYTES = Buffer.byteLength(ELLIPSIS, 'utf8');

/**
 * Keeps whole lines while they fit the response byte budget, so a caller never
 * receives a half-written line of a line-oriented result. A line it cuts is
 * marked, since an empty block tells the caller less than a visibly truncated
 * line does.
 */
export function capLinesByBytes(lines: string[]): CappedLines {
	const fit = fitToByteBudget(
		lines.map((line) => Buffer.byteLength(line, 'utf8')),
		1,
	);
	const kept = lines.slice(0, fit.count);
	if (fit.cutTo !== undefined) {
		const { text } = truncateByBytes(lines[fit.count], fit.cutTo - ELLIPSIS_BYTES);
		kept.push(`${text}${ELLIPSIS}`);
	}
	return {
		lines: kept,
		returnedBytes: Buffer.byteLength(kept.join('\n'), 'utf8'),
		totalBytes: Buffer.byteLength(lines.join('\n'), 'utf8'),
		truncated: fit.count < lines.length,
	};
}

export interface CappedRows<T> {
	rows: T[];
	totalBytes: number;
	truncated: boolean;
}

/**
 * Keeps whole rows, measured as JSON, while they fit the response byte budget.
 * A structured row cannot be cut inside, so a first row that alone exceeds the
 * budget leaves none.
 */
export function capRowsByBytes<T>(rows: T[]): CappedRows<T> {
	const sizes = rows.map((row) => Buffer.byteLength(JSON.stringify(row), 'utf8'));
	const fit = fitToByteBudget(sizes, 1);
	return {
		rows: rows.slice(0, fit.count),
		totalBytes: sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, sizes.length - 1),
		truncated: fit.count < rows.length,
	};
}

export interface ByteBudgetFit {
	/** How many leading items fit whole. */
	count: number;
	/**
	 * The bytes the next item may be cut to. Set when it does not fit and nothing
	 * kept before it, separators included, takes a byte, so that a response
	 * carries some of what was asked for.
	 */
	cutTo?: number;
}

/**
 * Keeps whole items, in order, while they fit the response byte budget. A caller
 * that can cut an item cuts the one `cutTo` is set for; one that cannot leaves
 * it out.
 */
export function fitToByteBudget(sizes: number[], separatorBytes: number): ByteBudgetFit {
	const maxBytes = contentMaxBytes();
	let count = 0;
	let bytes = 0;
	for (const size of sizes) {
		const separator = count === 0 ? 0 : separatorBytes;
		if (bytes + separator + size > maxBytes) {
			return bytes === 0 ? { count, cutTo: maxBytes - separator } : { count };
		}
		count++;
		bytes += separator + size;
	}
	return { count };
}

export function truncateByBytes(
	text: string,
	maxBytes: number = contentMaxBytes(),
): TruncatedContent {
	const buffer = Buffer.from(text, 'utf8');
	const cut = truncateUtf8(buffer, maxBytes);
	return {
		text: cut.truncated ? cut.bytes.toString('utf8') : text,
		truncated: cut.truncated,
		returnedBytes: cut.returnedBytes,
		totalBytes: buffer.byteLength,
	};
}

export interface TruncatedUtf8 {
	bytes: Buffer;
	truncated: boolean;
	returnedBytes: number;
}

export function truncateUtf8(bytes: Buffer, maxBytes: number): TruncatedUtf8 {
	if (bytes.byteLength <= maxBytes) {
		return { bytes, truncated: false, returnedBytes: bytes.byteLength };
	}
	// Cut back to a character boundary, so the text returned is a byte-exact
	// prefix of the input. Slicing mid-sequence leaves Node decoding the partial
	// character as U+FFFD, which both pushes the result past maxBytes and puts a
	// character in the caller's copy that the page never contained.
	// Clamped here rather than at the call sites, because maxBytes is a public
	// parameter and a negative one would make subarray count from the end.
	let end = Math.max(0, maxBytes);
	while (end > 0 && isContinuationByte(bytes[end])) {
		end--;
	}
	return { bytes: bytes.subarray(0, end), truncated: true, returnedBytes: end };
}

// UTF-8 continuation bytes are 0b10xxxxxx. A cut whose next byte is one of them
// lands inside a multi-byte character.
function isContinuationByte(byte: number): boolean {
	return (byte & 0xc0) === 0x80;
}
