import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { ApiUndeleteResponse } from 'mwn';
import type { Tool } from '../runtime/tool.ts';
import type { ToolContext } from '../runtime/context.ts';
import { formatEditComment } from '../wikis/utils.ts';

const inputSchema = {
	title: z.string().describe('Wiki page title'),
	comment: z.string().optional().describe('Reason for undeleting the page'),
} as const;

export const undeletePage: Tool<typeof inputSchema> = {
	name: 'undelete-page',
	description:
		'Restores a previously deleted wiki page, including its full revision history, and returns the restored title. The page must currently be in a deleted state (from delete-page); fails if no deleted revisions exist for the title or the authenticated user lacks the undelete permission.',
	inputSchema,
	annotations: {
		title: 'Undelete page',
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: true,
		openWorldHint: true,
	},
	failureVerb: 'undelete page',
	requiredRights: ['edit', 'undelete', ['createpage', 'createtalk']],
	target: (a) => a.title,

	async handle({ title, comment }, ctx: ToolContext): Promise<CallToolResult> {
		const mwn = await ctx.mwn();
		const response = (await ctx.edit.submit(mwn, {
			action: 'undelete',
			title,
			reason: formatEditComment(ctx, 'undelete-page', comment),
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- action=undelete response shape; trusted at this boundary
		})) as { undelete: ApiUndeleteResponse & { revisions?: number } };
		const data = response.undelete;

		return ctx.format.ok({
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mwn API response shape; trusted at this boundary
			title: data.title as string,
			restored: true as const,
			revisionCount: data.revisions,
		});
	},
};
