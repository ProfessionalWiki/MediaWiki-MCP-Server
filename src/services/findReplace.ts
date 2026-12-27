import type { CallToolResult } from '@modelcontextprotocol/server';
import type { Mwn } from 'mwn';
import type { ResponseFormatter } from '../results/response.ts';
import { readPage } from '../wikis/readPage.ts';
import type { EditTarget } from './pageEdit.ts';

export interface Replacement {
	readonly find: string;
	readonly replaceWith: string;
}

// Past this many the count tells a caller nothing more, and each hit costs a
// comparison as long as the find, so counting stops here.
const COUNTED_OCCURRENCES = 1000;

type Splice =
	| { readonly text: string; readonly baseRevisionId: number | undefined }
	| { readonly refusal: CallToolResult };

export async function findReplaceSplice(
	{ title, section, latestId }: EditTarget,
	replacements: readonly Replacement[],
	format: ResponseFormatter,
	mwn: Mwn,
): Promise<Splice> {
	const page = await readPage(mwn, title, {
		rvprop: 'ids|content',
		// The edit goes to the title named, so the read must not follow a redirect.
		redirects: false,
		...(section !== undefined ? { rvsection: section } : {}),
	});
	if (page.missing) {
		return { refusal: format.notFound(`Page "${title}" not found`) };
	}
	if (page.invalid) {
		return { refusal: format.invalidInput(`"${title}" is not a valid page title`) };
	}
	const rev = page.revisions?.[0];
	const current = rev?.content;
	if (typeof current !== 'string') {
		// The API answers each of these with an empty slot rather than an error.
		if (section !== undefined) {
			// Matches what a write reports for nosuchsection.
			return {
				refusal: format.notFound(`Section ${section} does not exist`, 'nosuchsection'),
			};
		}
		// mwn's ApiRevision does not declare texthidden.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mwn API response shape; trusted at this boundary
		if ((rev as { texthidden?: boolean } | undefined)?.texthidden === true) {
			return {
				refusal: format.permissionDenied(
					`The current revision of "${title}" has its text hidden, so it cannot be read to edit`,
				),
			};
		}
		return {
			refusal: format.error('upstream_failure', `The wiki returned no content for "${title}"`),
		};
	}
	// latestId refuses any newer revision, as on every write, though the splice
	// might survive it.
	if (latestId !== undefined && rev?.revid !== latestId) {
		return {
			refusal: format.conflict(
				`Page "${title}" is at revision ${rev?.revid}, not ${latestId}, so it has been edited since the revision named. Re-read it and send the edit again.`,
			),
		};
	}

	const located = locate(current, replacements);
	if ('matches' in located) {
		return { text: splice(current, located.matches), baseRevisionId: rev?.revid };
	}
	return { refusal: format.invalidInput(refusalMessage(located, title, section)) };
}

interface Match {
	readonly index: number;
	readonly start: number;
	readonly end: number;
	readonly replaceWith: string;
}

interface Unlocated {
	readonly index: number;
	readonly occurrences: number;
	readonly mayHaveLanded: boolean;
}

interface Overlap {
	readonly index: number;
	readonly other: number;
}

interface Refused {
	readonly unlocated: readonly Unlocated[];
	readonly overlapping: readonly Overlap[];
}

// Every find is matched against the target as read, never as an earlier
// replacement leaves it, so the order of the list cannot change the result.
function locate(
	current: string,
	replacements: readonly Replacement[],
): { readonly matches: readonly Match[] } | Refused {
	// Exact, never whitespace-tolerant: one leading space turns a wikitext line
	// into a <pre> block.
	const scanned = replacements.map((replacement, index) => ({
		index,
		...replacement,
		...occurrencesOf(current, replacement.find),
	}));
	// A find that still matches makes a landed claim unreliable either way: a
	// chain with a mistyped head never landed, and one that did land leaves the
	// rest matching, so resending them would apply them twice.
	const claimable = !scanned.some(({ count }) => count === 1);

	const matches: Match[] = [];
	const unlocated: Unlocated[] = [];
	for (const { index, find, replaceWith, first, count } of scanned) {
		if (count === 1) {
			matches.push({ index, start: first, end: first + find.length, replaceWith });
			continue;
		}
		// Claimed only for a replaceWith as specific as find and unique, since a
		// false claim costs the caller its change.
		const mayHaveLanded =
			claimable &&
			count === 0 &&
			replaceWith.length >= find.length &&
			occurrencesOf(current, replaceWith).count === 1;
		unlocated.push({ index, occurrences: count, mayHaveLanded });
	}
	const overlapping = overlaps(matches);
	return unlocated.length === 0 && overlapping.length === 0
		? { matches }
		: { unlocated, overlapping };
}

// Counts overlapping matches: a find such as `\n\n` that begins inside its own
// previous match names two different splices.
function occurrencesOf(
	haystack: string,
	needle: string,
): { readonly first: number; readonly count: number } {
	const first = haystack.indexOf(needle);
	let count = 0;
	for (
		let at = first;
		at !== -1 && count < COUNTED_OCCURRENCES;
		at = haystack.indexOf(needle, at + 1)
	) {
		count++;
	}
	return { first, count };
}

function overlaps(matches: readonly Match[]): Overlap[] {
	return matches.flatMap((match, at) =>
		matches
			.slice(at + 1)
			.filter((other) => match.start < other.end && other.start < match.end)
			.map((other) => ({ index: match.index, other: other.index })),
	);
}

// By index: String#replace would read `$&` and `$1` in replaceWith.
function splice(current: string, matches: readonly Match[]): string {
	let text = '';
	let from = 0;
	for (const { start, end, replaceWith } of [...matches].sort((a, b) => a.start - b.start)) {
		text += current.slice(from, start) + replaceWith;
		from = end;
	}
	return text + current.slice(from);
}

function refusalMessage(
	{ unlocated, overlapping }: Refused,
	title: string,
	section: number | undefined,
): string {
	const failures = [
		...unlocated.map(unlocatedText),
		...overlapping.map(
			({ index, other }) =>
				`replacements[${index}] and replacements[${other}] match overlapping text`,
		),
	];
	const remedies = [
		unlocated.some(({ occurrences }) => occurrences === 0) ? missingRemedy(section) : '',
		unlocated.some(({ occurrences }) => occurrences > 1) ? repeatedRemedy(section) : '',
		overlapping.length > 0
			? 'Merge replacements whose matches overlap into one whose find spans both.'
			: '',
	].filter((remedy) => remedy !== '');
	return `No replacement was made in ${scopeName(title, section)}: ${failures.join('; ')}. ${remedies.join(' ')}`;
}

function unlocatedText({ index, occurrences, mayHaveLanded }: Unlocated): string {
	if (occurrences > 1) {
		const counted =
			occurrences === COUNTED_OCCURRENCES ? `${occurrences} or more` : `${occurrences}`;
		return `replacements[${index}].find appears ${counted} times`;
	}
	return mayHaveLanded
		? `replacements[${index}].find did not appear, but its replaceWith is already present, so it may have landed already`
		: `replacements[${index}].find did not appear`;
}

// section confines every find, so one that lies elsewhere cannot be copied into it.
function missingRemedy(section: number | undefined): string {
	const outside =
		section === undefined ? '' : `, or omit section if one lies outside section ${section}`;
	return `Read the current wikitext with get-page and copy each find from it exactly, whitespace and template markup included${outside}.`;
}

function repeatedRemedy(section: number | undefined): string {
	const narrower =
		section === undefined ? ', or set section if every find lies in one section' : '';
	return `Extend a find that appears more than once with the text around it so it names one occurrence${narrower}.`;
}

function scopeName(title: string, section: number | undefined): string {
	return section === undefined ? `page "${title}"` : `section ${section} of "${title}"`;
}
