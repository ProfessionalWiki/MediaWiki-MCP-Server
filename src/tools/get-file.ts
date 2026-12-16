import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { ApiPage, ImageInfo } from 'mwn';
import type { Tool } from '../runtime/tool.ts';
import type { ToolContext } from '../runtime/context.ts';
import { fileTitle } from '../wikis/fileTitle.ts';

const inputSchema = {
	title: z.string().describe('File title (with or without the "File:" prefix)'),
} as const;

export const getFile: Tool<typeof inputSchema> = {
	name: 'get-file',
	description:
		'Returns metadata for a file (uploader, timestamp, size, MIME type) along with download URLs for a thumbnail and the original file. For the file itself through the server, as an image to look at, as the contents of a text-based file, or as the text layer of a PDF or DjVu file, use get-file-data. The File: prefix is added automatically if omitted.',
	inputSchema,
	annotations: {
		title: 'Get file',
		readOnlyHint: true,
		destructiveHint: false,
		idempotentHint: true,
		openWorldHint: true,
	},
	failureVerb: 'retrieve file data',
	target: (a) => a.title,

	async handle({ title }, ctx: ToolContext): Promise<CallToolResult> {
		const mwn = await ctx.mwn();

		const response = await mwn.request({
			action: 'query',
			titles: fileTitle(title),
			prop: 'imageinfo',
			iiprop: 'url|size|mime|timestamp|user',
			iiurlwidth: 200,
			formatversion: '2',
		});

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mwn API response shape; trusted at this boundary
		const page = response.query?.pages?.[0] as ApiPage | undefined;

		// A file served from a shared repository such as Commons has no page on
		// this wiki, so the wiki calls it missing while still describing the file.
		const info: ImageInfo | undefined = page?.imageinfo?.[0];
		if (page === undefined || info === undefined) {
			return ctx.format.notFound(`File "${title}" not found`);
		}

		return ctx.format.ok({
			title: page.title,
			descriptionUrl: info.descriptionurl,
			timestamp: info.timestamp,
			user: info.user,
			size: info.size,
			mime: info.mime,
			url: info.url,
			thumbnailUrl: (info as ImageInfo & { thumburl?: string }).thumburl,
		});
	},
};
