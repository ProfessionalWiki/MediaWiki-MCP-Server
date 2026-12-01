import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { ApiDeleteResponse } from 'mwn';
import type { Tool } from '../runtime/tool.ts';
import type { ToolContext } from '../runtime/context.ts';
import { formatEditComment } from '../wikis/utils.ts';

const inputSchema = {
	title: z.string().describe('Wiki page title'),
	comment: z.string().optional().describe('Reason for deleting the page'),
} as const;

export const deletePage: Tool<typeof inputSchema> = {
	name: 'delete-page',
	description:
		'Removes a wiki page from public view and returns the deleted title. This is a soft delete: the page and its revision history remain in the database and can be restored with undelete-page until an administrator purges them. Fails if the page does not exist or the authenticated user lacks the delete permission.',
	inputSchema,
	annotations: {
		title: 'Delete page',
		readOnlyHint: false,
		destructiveHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	failureVerb: 'delete page',
	requiredRights: ['delete'],
	target: (a) => a.title,

	async handle({ title, comment }, ctx: ToolContext): Promise<CallToolResult> {
		const mwn = await ctx.mwn();
		const response = (await ctx.edit.submit(mwn, {
			action: 'delete',
			title,
			reason: formatEditComment(ctx, 'delete-page', comment),
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- action=delete response shape; trusted at this boundary
		})) as { delete: ApiDeleteResponse & { logid?: number } };
		const data = response.delete;
		return ctx.format.ok({
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mwn API response shape; trusted at this boundary
			title: data.title as string,
			deleted: true as const,
			logId: data.logid,
		});
	},
};
