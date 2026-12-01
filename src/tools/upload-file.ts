import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { ApiUploadParams } from 'types-mediawiki-api';
import type { ApiUploadResponse } from 'mwn';
import type { Tool } from '../runtime/tool.ts';
import type { ToolContext } from '../runtime/context.ts';
import { UploadValidationError } from '../wikis/uploadDirs.ts';
import { fileExists } from '../wikis/fileExistence.ts';
import { formatEditComment } from '../wikis/utils.ts';
import { uploadedFile } from '../wikis/fileUpload.ts';

const inputSchema = {
	filepath: z.string().describe('File path on the local disk'),
	title: z.string().describe('File title (with or without the "File:" prefix)'),
	text: z.string().describe('Wikitext of the file description page'),
	comment: z.string().optional().describe('Reason for uploading the file'),
} as const;

export const uploadFile: Tool<typeof inputSchema> = {
	name: 'upload-file',
	description:
		"Uploads a file from the local disk into the wiki's File namespace and returns the resulting file title and URL. The upload appears in the wiki's upload log. The operator restricts which directories are readable; filepath must be an absolute path inside a configured upload directory, or the call fails before contacting the wiki. Fails if a file with the target title already exists (the wiki does not silently overwrite existing files). To upload directly from a remote web address instead of a local path, use upload-file-from-url. To replace an existing file with a new revision, use update-file.",
	inputSchema,
	annotations: {
		title: 'Upload file',
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: true,
		openWorldHint: true,
	},
	failureVerb: 'upload file',
	requiredRights: ['edit', 'upload', 'createpage'],
	target: (a) => a.title,

	async handle({ filepath, title, text, comment }, ctx: ToolContext): Promise<CallToolResult> {
		let resolvedPath: string;
		try {
			resolvedPath = await ctx.uploadDirs.resolve(filepath);
		} catch (error) {
			if (error instanceof UploadValidationError) {
				return ctx.format.invalidInput(`Failed to upload file: ${error.message}`);
			}
			throw error;
		}

		const mwn = await ctx.mwn();
		// The upload ignores the wiki's warnings, `exists` among them, so the wiki
		// would replace the file rather than refuse.
		if (await fileExists(mwn, title)) {
			return ctx.format.conflict(
				`File "${title}" already exists. To replace it with a new revision, use update-file.`,
			);
		}

		const params: ApiUploadParams = {
			comment: formatEditComment(ctx, 'upload-file', comment),
		};
		const data: ApiUploadResponse = await ctx.edit.submitUpload(
			mwn,
			resolvedPath,
			title,
			text,
			params,
		);

		return uploadedFile(ctx, data, title);
	},
};
