import type { UserRights } from '../../src/wikis/userRights.ts';

/** Rights that no wiki can say, as for a caller with no token. */
export const rightsUnknown: UserRights = { of: async () => undefined, invalidate: () => {} };

/** The rights the caller holds, by wiki key; unknown on a wiki not listed. */
export function rightsOn(byWiki: Record<string, readonly string[]>): UserRights {
	return {
		of: async (wikiKey) => (Object.hasOwn(byWiki, wikiKey) ? new Set(byWiki[wikiKey]) : undefined),
		invalidate: () => {},
	};
}

/** The same rights on every wiki. */
export function rightsEverywhere(rights: readonly string[]): UserRights {
	return { of: async () => new Set(rights), invalidate: () => {} };
}
