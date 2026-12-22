// src/auth/stdioSignIn.ts
import { browserAuth } from './browserAuth.ts';
import { fetchMetadata, type WikiSlice } from './metadata.ts';
import { classifyRefreshError, OAuthFlowError } from './oauthFlow.ts';
import { refreshIfNeeded } from './tokenRefresh.ts';
import { createTokenStore } from './tokenStore.ts';
import { usesOAuthSignIn } from '../config/loadConfig.ts';

export interface AcquireCtx {
	wiki: WikiSlice;
	oauth2ClientId: string | undefined | null;
	oauth2ClientSecret?: string | null;
	scopes?: string[];
	callbackPort?: number;
}

/** The stdio server signing in to OAuth wikis itself, with the user's browser. */
export class StdioSignIn {
	// Concurrent calls to one wiki share one refresh or one browser sign-in.
	private readonly pending = new Map<string, Promise<string>>();

	public acquire(wikiKey: string, ctx: AcquireCtx): Promise<string> {
		const existing = this.pending.get(wikiKey);
		if (existing !== undefined) {
			return existing;
		}
		const pending = acquireToken(wikiKey, ctx).finally(() => {
			this.pending.delete(wikiKey);
		});
		this.pending.set(wikiKey, pending);
		return pending;
	}
}

async function acquireToken(wikiKey: string, ctx: AcquireCtx): Promise<string> {
	if (!usesOAuthSignIn(ctx)) {
		throw new Error(`Wiki '${wikiKey}' has no oauth2ClientId; cannot acquire OAuth token.`);
	}
	const clientSecret = ctx.oauth2ClientSecret?.trim() || undefined;
	const cur = (await createTokenStore().read()).tokens[wikiKey];
	if (cur !== undefined) {
		try {
			const md = await fetchMetadata(wikiKey, ctx.wiki);
			// A token another issuer granted, under a key since pointed at a different
			// wiki, is replaced by signing in again rather than sent there.
			if (cur.issuer === undefined || cur.issuer === md.issuer) {
				return await refreshIfNeeded(
					wikiKey,
					{ clientId: ctx.oauth2ClientId, clientSecret, metadata: md },
					cur,
				);
			}
		} catch (err: unknown) {
			const refreshRefused = err instanceof OAuthFlowError && classifyRefreshError(err) === 'dead';
			if (!refreshRefused) {
				throw err;
			}
		}
	}
	return browserAuth(wikiKey, {
		wiki: ctx.wiki,
		clientId: ctx.oauth2ClientId,
		clientSecret,
		scopes: ctx.scopes,
		callbackPort: ctx.callbackPort,
	});
}
