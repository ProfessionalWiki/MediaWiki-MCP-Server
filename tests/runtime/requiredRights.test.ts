import { describe, it, expect } from 'vitest';
import { rightsAllow, rightsInstructions } from '../../src/runtime/requiredRights.ts';
import { standardTools } from '../../src/tools/standardTools.ts';
import { isWriteTool } from '../../src/runtime/wikiCapability.ts';
import type { WikiConfig } from '../../src/config/loadConfig.ts';
import type { WikiProbe } from '../../src/wikis/wikiProbe.ts';
import { probeReporting } from '../helpers/fakeContext.ts';
import { rightsOn, rightsUnknown } from '../helpers/fakeUserRights.ts';

const wiki: WikiConfig = {
	sitename: 'Test',
	server: 'https://test.wiki',
	articlepath: '/wiki',
	scriptpath: '/w',
};

const noExtensions: WikiProbe = {
	inspect: async () => ({ reachable: true, extensions: new Set() }),
	invalidate: () => {},
};

const deletePage = { name: 'delete-page', requiredRights: ['delete'] };
const updatePage = { name: 'update-page', requiredRights: ['edit'] };
const neowikiDeleteSchema = { name: 'neowiki-delete-schema', requiredRights: ['delete'] };
const cargoQuery = { name: 'cargo-query', requiredRights: ['runcargoqueries'] };

describe('rightsAllow', () => {
	it('needs every right listed', () => {
		expect(rightsAllow(new Set(['edit']), ['edit', 'protect'])).toBe(false);
	});

	it('takes any one of a list of alternatives', () => {
		expect(
			rightsAllow(new Set(['edit', 'createtalk']), ['edit', ['createpage', 'createtalk']]),
		).toBe(true);
	});

	it('refuses when none of the alternatives is held', () => {
		expect(rightsAllow(new Set(['edit']), ['edit', ['createpage', 'createtalk']])).toBe(false);
	});
});

describe('rightsInstructions', () => {
	it('names, per wiki, the tools the caller lacks the rights for', async () => {
		const [paragraph] = await rightsInstructions(
			[deletePage, updatePage, { name: 'get-page' }],
			{ a: wiki, b: wiki },
			rightsOn({ a: ['edit'], b: ['delete', 'edit'] }),
			probeReporting({}),
		);

		expect(paragraph).toContain('delete-page');
		expect(paragraph).toContain('"a"');
		expect(paragraph).not.toContain('"b"');
		expect(paragraph).not.toContain('update-page');
		expect(paragraph).not.toContain('get-page');
	});

	it('says nothing while the rights cover every tool', async () => {
		const paragraphs = await rightsInstructions(
			[deletePage, updatePage],
			{ a: wiki },
			rightsOn({ a: ['delete', 'edit'] }),
			probeReporting({}),
		);

		expect(paragraphs).toEqual([]);
	});

	it('says nothing of a wiki whose rights for the caller are unknown', async () => {
		const paragraphs = await rightsInstructions(
			[deletePage],
			{ a: wiki },
			rightsUnknown,
			probeReporting({}),
		);

		expect(paragraphs).toEqual([]);
	});

	it('says nothing of a read-only wiki', async () => {
		const paragraphs = await rightsInstructions(
			[deletePage],
			{ a: { ...wiki, readOnly: true } },
			rightsOn({ a: ['edit'] }),
			probeReporting({}),
		);

		expect(paragraphs).toEqual([]);
	});

	it('names a read tool on a read-only wiki', async () => {
		const [paragraph] = await rightsInstructions(
			[cargoQuery],
			{ a: { ...wiki, readOnly: true } },
			rightsOn({ a: ['read'] }),
			probeReporting({}),
		);

		expect(paragraph).toContain('cargo-query');
	});

	it("leaves out a pack's tool on a wiki without its extension", async () => {
		const paragraphs = await rightsInstructions(
			[neowikiDeleteSchema],
			{ a: wiki },
			rightsOn({ a: ['edit'] }),
			noExtensions,
		);

		expect(paragraphs).toEqual([]);
	});
});

describe('write tools', () => {
	it('each declare the user rights they need', () => {
		const undeclared = standardTools
			.filter(isWriteTool)
			.filter((tool) => tool.requiredRights === undefined)
			.map((tool) => tool.name);

		expect(undeclared).toEqual([]);
	});
});
