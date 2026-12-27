import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { Mwn } from 'mwn';
import type { Tool } from '../runtime/tool.ts';
import type { ToolContext } from '../runtime/context.ts';
import { botArgSchema } from '../runtime/botArg.ts';
import { sectionNotFound } from '../errors/tailoredErrors.ts';
import { formatEditComment, resolveBotFlag } from '../wikis/utils.ts';
import { findReplaceSplice, type Replacement } from '../services/findReplace.ts';
import { submitPageEdit } from '../services/pageEdit.ts';
import { sectionHeadingError } from '../services/sectionHeadingGuard.ts';
import { subsectionRemovalError } from '../services/subsectionGuard.ts';
import { unreadContentError } from '../services/unreadContentGuard.ts';

const OPERATIONS = ['replace', 'append', 'prepend', 'find-replace'] as const;
type Operation = (typeof OPERATIONS)[number];

// `section='new'` was removed; a caller sending it gets this instead of a bare
// type error naming a number. Delete this constant and the `error` function
// below once the release carrying that removal has shipped — see the Breaking
// changes entry in CHANGELOG.md.
const SECTION_NEW_REMOVED =
	'update-page no longer creates sections. To add one, use operation=\'append\' with a source that begins with the heading, for example "\\n\\n== History ==\\n\\nBody.".';

// Each find is a scan of the whole target, so this bounds the scans one call makes.
const MAX_REPLACEMENTS = 100;

const inputSchema = {
	title: z.string().describe('Wiki page title'),
	operation: z
		.enum(OPERATIONS)
		.optional()
		.describe(
			"What the write does to the target: 'replace' overwrites it with source, 'append' and 'prepend' add source to it, and 'find-replace' rewrites only the text each find in replacements names and leaves the rest of the target byte for byte. With section=N, 'append' writes at the end of that section and 'prepend' immediately above that section's heading, which inserts a new section before an existing one. Defaults to 'replace'.",
		),
	source: z
		.string()
		.optional()
		.describe(
			'The content to write, in the existing page\'s content model. Required for every operation except find-replace, and refused for that one. An appended source that opens a new section must begin on its own line, as in "\\n\\n== History ==\\n\\nBody."; without the leading newline the heading runs on from the last line of the page and is not recognised as a heading.',
		),
	replacements: z
		.array(
			z.strictObject({
				find: z
					.string()
					.min(1)
					.describe(
						'The existing wikitext to rewrite, matched in full and exactly, whitespace and template markup included.',
					),
				replaceWith: z
					.string()
					.describe('What find becomes; an empty string deletes the text find matched.'),
			}),
		)
		.min(1)
		.max(MAX_REPLACEMENTS)
		.optional()
		.describe(
			"What operation='find-replace' rewrites: each find and what it becomes. Required for that operation, and refused for any other. Each find must match exactly one place in the target as it was before any of them, so their order does not matter, and no two may match overlapping text. If any fails, nothing is written and the refusal names each that failed.",
		),
	latestId: z
		.number()
		.int()
		.positive()
		.optional()
		.describe(
			'Base revision ID for edit-conflict detection; any get-page read that returns wikitext reports it as latestRevisionId. Required when section is set, because the wiki resolves a section number against this revision rather than against whichever is current. If omitted on a write that is not scoped to a section, the update is applied without conflict detection.',
		),
	comment: z.string().optional().describe('Summary of the edit'),
	section: z
		.number({
			error: (issue) => (issue.input === 'new' ? SECTION_NEW_REMOVED : undefined),
		})
		.int()
		.nonnegative()
		.optional()
		.describe(
			'Section number (0 = lead; 1..N = heading sections), from the section list get-page reports. Confines the write to that section: omit it to act on the whole page. A replace also takes out every subsection nested under the section; see removeSubsections.',
		),
	mode: z
		.enum(['append', 'prepend'])
		.optional()
		.describe(
			"Deprecated older spelling of operation='append' and operation='prepend'. Send operation instead.",
		),
	bot: botArgSchema,
	removeUnreadContent: z
		.boolean()
		.optional()
		.describe(
			'Confirms that replacing content larger than a single read returns is meant to discard the part that was never returned. Required only when the target holds more bytes than one response carries and source holds fewer.',
		),
	removeSubsections: z
		.boolean()
		.optional()
		.describe(
			'Confirms that replacing this section is meant to remove the subsections nested under it. Required only when section is set and source contains fewer subsection headings than the section currently has.',
		),
} as const;

type UpdatePageArgs = z.infer<z.ZodObject<typeof inputSchema>>;

// The operation a call means, resolved once with the fields it needs already
// narrowed. `mode` is the older spelling of the same choice and stays accepted.
// Which fields an operation requires is a rule the flat schema cannot state —
// every field is independently optional — so it is stated here instead, and
// each refusal names both the field and the operation that decided it.
type WritePlan =
	| { readonly error: string }
	| { readonly operation: 'find-replace'; readonly replacements: readonly Replacement[] }
	| { readonly operation: 'replace' | 'append' | 'prepend'; readonly source: string };

function writePlan(args: UpdatePageArgs): WritePlan {
	const { operation, mode, source, replacements, section, latestId } = args;
	if (operation !== undefined && mode !== undefined && operation !== mode) {
		return {
			error: `operation is '${operation}' but mode is '${mode}'. mode is the older spelling of the same choice; send operation alone.`,
		};
	}
	const resolved: Operation = operation ?? mode ?? 'replace';
	if (resolved !== 'find-replace' && replacements !== undefined) {
		return {
			error: `replacements belongs to operation 'find-replace', not '${resolved}'.`,
		};
	}
	// A section number is only meaningful alongside the revision it was read
	// from: the wiki resolves it against whichever revision is current, so an
	// index that has since shifted addresses a different section. Required for a
	// replace alone, because that is where the mistake destroys the section it
	// lands on; a delta put in the wrong section is misplaced, not lost, and
	// shows in the diff. find-replace addresses its target by the text it
	// matches rather than by position, so it is unaffected either way. Section 0
	// is the lead, which no insertion can move, so there is no ambiguity to
	// resolve and nothing to require.
	if (resolved === 'replace' && section !== undefined && section > 0 && latestId === undefined) {
		return {
			error: `Section ${section} names a different section once the page changes, so replacing a section needs latestId to say which revision the number was read from. Any get-page read that returns wikitext reports it as latestRevisionId.`,
		};
	}
	if (resolved === 'find-replace') {
		if (replacements === undefined) {
			return {
				error:
					"operation 'find-replace' needs replacements, a list of find and replaceWith pairs: the existing wikitext to rewrite, and what it becomes.",
			};
		}
		if (source !== undefined) {
			return {
				error:
					"operation 'find-replace' rewrites only the text its replacements match, so it takes no source. To overwrite the whole target instead, send source with operation 'replace'.",
			};
		}
		return { operation: resolved, replacements };
	}
	if (source === undefined) {
		return { error: `operation '${resolved}' needs source, the content to write.` };
	}
	if (args.removeUnreadContent !== undefined && resolved !== 'replace') {
		return {
			error: `removeUnreadContent confirms a replace that discards content too large to have been read, so it applies only to operation 'replace', not '${resolved}'.`,
		};
	}
	if (
		args.removeSubsections !== undefined &&
		(resolved !== 'replace' || args.section === undefined)
	) {
		return {
			error:
				"removeSubsections confirms a section replace that drops the subsections nested under it, so it applies only to operation 'replace' with section set.",
		};
	}
	return { operation: resolved, source };
}

// Every write shares its title, summary, scope and flags; only the field
// carrying the content and the revision it is based on differ by operation.
function commonEditParams(
	ctx: ToolContext,
	{ title, comment, section, bot }: UpdatePageArgs,
): Record<string, string | number | boolean> {
	const summary = formatEditComment(ctx, 'update-page', comment);
	return {
		action: 'edit',
		title,
		...(summary !== undefined ? { summary } : {}),
		nocreate: true,
		...(section !== undefined ? { section: String(section) } : {}),
		...(resolveBotFlag(ctx, bot) ? { bot: true } : {}),
	};
}

function buildEditParams(
	ctx: ToolContext,
	args: UpdatePageArgs,
	plan: { operation: 'replace' | 'append' | 'prepend'; source: string },
): Record<string, string | number | boolean> {
	const sourceField =
		plan.operation === 'append'
			? 'appendtext'
			: plan.operation === 'prepend'
				? 'prependtext'
				: 'text';
	return {
		...commonEditParams(ctx, args),
		[sourceField]: plan.source,
		...(args.latestId !== undefined ? { baserevid: args.latestId } : {}),
	};
}

async function findReplace(
	args: UpdatePageArgs,
	replacements: readonly Replacement[],
	ctx: ToolContext,
	mwn: Mwn,
): Promise<CallToolResult> {
	const splice = await findReplaceSplice(args, replacements, ctx.format, mwn);
	if ('refusal' in splice) {
		return splice.refusal;
	}
	return submitPageEdit(
		ctx,
		mwn,
		'update page',
		{
			...commonEditParams(ctx, args),
			text: splice.text,
			...(splice.baseRevisionId !== undefined ? { baserevid: splice.baseRevisionId } : {}),
		},
		args,
	);
}

export const updatePage: Tool<typeof inputSchema> = {
	name: 'update-page',
	description:
		"Writes to an existing wiki page and returns the new revision ID. Fails if the page does not exist; for new pages, use create-page. operation says what the write does and section says where: omit section to act on the whole page, or set it to confine the write to one section. For changing part of a page, use operation='find-replace', whose replacements carry only the text being rewritten, so nothing outside them can be lost and the rest of the page never has to travel to or from the caller. They are saved together as one revision or not at all. Pass latestId to make resending such a call safe when its result never arrived: if the first attempt landed, the resend is refused as a conflict. For replacing a target outright, use operation='replace', whose source must carry every byte meant to survive; it is refused when source would shorten a target too large for one read to return whole, since the rest was never seen. With section set above 0 it also takes out that section's heading, so source begins with a heading unless it is empty, and takes out every subsection nested under that section, is refused when source would drop them, and needs latestId to say which revision the section number was read from. operation='append' and 'prepend' add a delta: a new section at the end of the page is an append whose source begins with the heading, and with section set a prepend inserts one immediately above that section. Pass latestId (reported as latestRevisionId by any get-page read that returns wikitext) for edit-conflict detection: the write is rejected rather than silently clobbering a concurrent change. Each call is a separate revision, and resending an append or prepend whose result never arrived adds the delta a second time.",
	inputSchema,
	annotations: {
		title: 'Update page',
		readOnlyHint: false,
		destructiveHint: true,
		idempotentHint: false,
		openWorldHint: true,
	},
	failureVerb: 'update page',
	requiredRights: ['edit'],
	tailoredErrors: { nosuchsection: sectionNotFound },
	target: (a) => a.title,

	async handle(args, ctx: ToolContext): Promise<CallToolResult> {
		const plan = writePlan(args);
		if ('error' in plan) {
			return ctx.format.invalidInput(plan.error);
		}
		const mwn = await ctx.mwn();

		if (plan.operation === 'find-replace') {
			return findReplace(args, plan.replacements, ctx, mwn);
		}

		// Only a replace takes the section's subtree with it; a delta adds to the
		// section and removes nothing.
		if (plan.operation === 'replace') {
			// Before the subsection guard: a source that is a truncated prefix may
			// appear to drop subsections that simply lie past the cut, so that
			// guard's verdict on it would misdirect.
			const unreadError = await unreadContentError(args, plan.source, mwn);
			if (unreadError) {
				return ctx.format.invalidInput(unreadError);
			}
			const headingError = await sectionHeadingError(args, plan.source, mwn);
			if (headingError) {
				return ctx.format.invalidInput(headingError);
			}
			const removalError = await subsectionRemovalError(args, plan.source, ctx.sections, mwn);
			if (removalError) {
				return ctx.format.invalidInput(removalError);
			}
		}
		return submitPageEdit(ctx, mwn, 'update page', buildEditParams(ctx, args, plan), args);
	},
};
