import type { WikiConfig } from '../config/loadConfig.ts';
import type { WikiProbe } from '../wikis/wikiProbe.ts';
import type { UserRights } from '../wikis/userRights.ts';
import { packRefusal } from '../tools/extensions/index.ts';
import { WRITE_TOOL_NAMES } from './wikiCapability.ts';
import type { DeclaredTool } from './reconcile.ts';

/** Each entry is a right, or a list of rights any one of which will do. */
export type RequiredRights = readonly (string | readonly string[])[];

export function rightsAllow(rights: ReadonlySet<string>, required: RequiredRights): boolean {
	return required.every((right) =>
		typeof right === 'string' ? rights.has(right) : right.some((one) => rights.has(one)),
	);
}

/** Whether the caller's rights on the wiki are known to lack these. */
export async function rightsLacking(
	required: RequiredRights,
	wikiKey: string,
	userRights: UserRights,
): Promise<boolean> {
	const rights = await userRights.of(wikiKey);
	return rights !== undefined && !rightsAllow(rights, required);
}

/**
 * The paragraph naming, per wiki, the tools the caller lacks the user
 * rights for, so that a model asked for one of those actions says so rather
 * than reaching the result another way. None while no known rights rule a tool
 * out.
 */
export async function rightsInstructions(
	tools: readonly DeclaredTool[],
	wikis: Readonly<Record<string, WikiConfig>>,
	userRights: UserRights,
	wikiProbe: WikiProbe,
): Promise<string[]> {
	const perWiki = await Promise.all(
		Object.entries(wikis).map(async ([key, wiki]) => {
			// A read-only wiki refuses a write whatever the caller's rights.
			const callable =
				wiki.readOnly === true
					? tools.filter(({ name }) => !WRITE_TOOL_NAMES.includes(name))
					: tools;
			const lacked = await toolsBeyondRights(callable, key, userRights, wikiProbe);
			return lacked.length === 0
				? undefined
				: `${lacked.map((name) => `\`${name}\``).join(', ')} on wiki "${key}"`;
		}),
	);
	const listed = perWiki.filter((entry) => entry !== undefined);
	if (listed.length === 0) {
		return [];
	}
	return [
		`This session's sign-in lacks the user rights some tools need, so the wiki would refuse them: ${listed.join('; ')}. When asked for one of those actions there, tell the user their sign-in does not allow it, rather than reaching the same result another way, such as blanking a page instead of deleting it.`,
	];
}

// Among the tools that could otherwise run on the wiki: a pack tool counts only
// where its extension is installed.
async function toolsBeyondRights(
	tools: readonly DeclaredTool[],
	wikiKey: string,
	userRights: UserRights,
	wikiProbe: WikiProbe,
): Promise<string[]> {
	const lacked: string[] = [];
	for (const { name, requiredRights } of tools) {
		if (
			requiredRights !== undefined &&
			(await rightsLacking(requiredRights, wikiKey, userRights)) &&
			(await packRefusal(name, wikiKey, wikiProbe)) === undefined
		) {
			lacked.push(name);
		}
	}
	return lacked;
}
