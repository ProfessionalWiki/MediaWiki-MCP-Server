import type { ZodRawShape, z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { Tool } from './tool.ts';
import type { CallWiki, SharedContext, ToolContext } from './context.ts';
import { tailoredError } from '../errors/tailoredErrors.ts';
import { errorMessage } from '../errors/errorMessage.ts';
import { getCallerId, getRequestSignal, withRequestFields } from './requestContext.ts';
import { callDeadline, WIKI_CALL_TIMEOUT_MS } from './callDeadline.ts';
import { WikiTimeoutError } from '../errors/wikiTimeoutError.ts';
import { isWikiScoped, normalizeWikiArg } from './wikiArg.ts';
import {
	emitToolCall,
	extractUpstreamStatus,
	parseEnvelope,
	type ToolOutcome,
} from './instrument.ts';
import { structuredResult } from '../results/response.ts';
import { checkWikiCapability, isWriteTool } from './wikiCapability.ts';
import { monotonicNow } from './clock.ts';
import { usesOAuthSignIn } from './authShape.ts';
import { verifyWriteGrants } from '../auth/writeGrants.ts';

// The budget can expire before a write is submitted or after it is in flight,
// and the server cannot tell which. A caller that replays an append assuming it
// never landed would add the content twice.
const WRITE_TIMEOUT_CAVEAT =
	'. The change may or may not have been applied — check the wiki before retrying';

type WikiBound = Omit<ToolContext, keyof SharedContext>;

export function dispatch<TSchema extends ZodRawShape, TCtx extends SharedContext = ToolContext>(
	tool: Tool<TSchema, TCtx>,
	ctx: SharedContext & Omit<TCtx, keyof WikiBound>,
): (args: z.infer<z.ZodObject<TSchema>>) => Promise<CallToolResult> {
	return async (args) => {
		let resolved: CallWiki | undefined;
		if (isWikiScoped(tool)) {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the `wiki` field is merged into the schema by register(); not in the static TSchema
			const raw = (args as { wiki?: unknown }).wiki;
			// normalizeWikiArg trims and strips the mcp://wikis/ prefix, so a
			// whitespace-only or bare-prefix value normalizes to '' — treat that
			// as omitted and fall back to the default wiki.
			const normalized = typeof raw === 'string' ? normalizeWikiArg(raw) : '';
			const key = normalized !== '' ? normalized : ctx.defaultWikiKey;
			const config = ctx.wikis.get(key);
			if (config === undefined) {
				const configured = Object.keys(ctx.wikis.getAll());
				return ctx.format.invalidInput(
					`Wiki "${key}" not found. Configured wikis: ${configured.join(', ')}`,
				);
			}
			resolved = { key, config };
			const guardError = await checkWikiCapability(tool.name, resolved, ctx);
			if (guardError) {
				return guardError;
			}
			if (config.readOnly === true && isWriteTool(tool)) {
				return ctx.format.permissionDenied(`Wiki "${key}" is configured read-only.`);
			}
		}
		const wiki = resolved;
		const callCtx = contextFor<TCtx>(ctx, wiki);

		const body = async (): Promise<CallToolResult> => {
			const requiredGrants = wiki?.config.oauth2RequiredWriteGrants;
			if (
				wiki !== undefined &&
				isWriteTool(tool) &&
				requiredGrants !== undefined &&
				(ctx.auth.stdioSignIn === null || !usesOAuthSignIn(wiki.config))
			) {
				return ctx.format.permissionDenied(
					'OAuth write-grant verification requires stdio OAuth sign-in.',
				);
			}
			// Only a wiki-scoped tool acts on the wiki it resolves, so only it needs
			// that wiki's token. The rest work on server-local state or anonymous
			// probes, and must stay reachable while that wiki's sign-in is broken.
			const { stdioSignIn } = ctx.auth;
			if (stdioSignIn !== null && wiki !== undefined && usesOAuthSignIn(wiki.config)) {
				const { key, config } = wiki;
				let token: string;
				try {
					token = await stdioSignIn.acquire(key, {
						wiki: { server: config.server, scriptpath: config.scriptpath },
						oauth2ClientId: config.oauth2ClientId,
						callbackPort:
							typeof config.oauth2CallbackPort === 'number' ? config.oauth2CallbackPort : undefined,
					});
				} catch (err: unknown) {
					const message = errorMessage(err);
					return ctx.format.error('authentication', `OAuth login required: ${message}`);
				}
				if (isWriteTool(tool) && requiredGrants !== undefined) {
					try {
						await verifyWriteGrants(config.server, config.scriptpath, token, requiredGrants);
					} catch {
						return ctx.format.permissionDenied('OAuth write grants could not be verified.');
					}
				}
				// withRequestFields (not withRequestContext) so the request's signal
				// survives into the token-scoped run.
				return withRequestFields({ runtimeToken: { value: token, wikiKey: key } }, () =>
					runDispatchInner(tool, callCtx, args, key),
				);
			}
			return runDispatchInner(tool, callCtx, args, wiki?.key);
		};

		return body();
	};
}

function contextFor<TCtx extends SharedContext>(
	ctx: SharedContext & Omit<TCtx, keyof WikiBound>,
	wiki: CallWiki | undefined,
): TCtx {
	if (wiki === undefined) {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a tool that acts on no wiki takes the shared context as it is
		return ctx as unknown as TCtx;
	}
	const bound: WikiBound = {
		wiki,
		mwn: () => ctx.mwnFor(wiki.key),
		edit: ctx.editFor(wiki),
	};
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a tool that acts on a wiki takes the shared context and that wiki's services
	return { ...ctx, ...bound } as unknown as TCtx;
}

async function runDispatchInner<TSchema extends ZodRawShape, TCtx extends SharedContext>(
	tool: Tool<TSchema, TCtx>,
	ctx: TCtx,
	args: z.infer<z.ZodObject<TSchema>>,
	resolvedKey?: string,
): Promise<CallToolResult> {
	const started = monotonicNow();
	let outcome: ToolOutcome = 'success';
	let errorText: string | undefined;
	let upstreamStatus: number | undefined;
	let result: CallToolResult;

	try {
		// Armed here rather than around the whole of dispatch() so an interactive
		// OAuth login does not spend the budget before the tool runs.
		result = await withRequestFields(
			{ deadline: callDeadline(WIKI_CALL_TIMEOUT_MS, 'calling') },
			() => tool.handle(args, ctx),
		);
		if (result.isError) {
			const first = result.content[0];
			const text =
				first !== undefined && 'text' in first && typeof first.text === 'string'
					? first.text
					: undefined;
			const env = parseEnvelope(text);
			// Fall back to upstream_failure when the envelope is missing or
			// unparseable rather than letting outcome stay 'success' — that
			// would emit a misleading info-level telemetry line on a result
			// that's flagged as an error.
			outcome = env.category ?? 'upstream_failure';
			if (env.message) {
				errorText = env.message;
			}
		}
	} catch (err) {
		const classified = ctx.errors.classify(err);
		const rawMessage = errorMessage(err);
		const tailored = tailoredError(tool.tailoredErrors, classified.code, rawMessage);
		const category = tailored?.category ?? classified.category;

		outcome = category;
		upstreamStatus = extractUpstreamStatus(err);

		const verb = tool.failureVerb ?? tool.name;
		let finalMessage = tailored?.message ?? `Failed to ${verb}: ${rawMessage}`;
		if (err instanceof WikiTimeoutError && err.phase === 'calling' && isWriteTool(tool)) {
			finalMessage += WRITE_TIMEOUT_CAVEAT;
		}
		errorText = finalMessage;

		// A cancelled call fails on the way down — mwn surfaces the torn-down
		// request as a malformed response rather than as an abort — so the
		// classification describes the teardown, not the wiki. Reporting it as an
		// upstream failure would make every cancellation look like an outage.
		// The result is still built, and still discarded: the caller has gone.
		if (getRequestSignal()?.aborted === true) {
			ctx.logger.info('Tool call cancelled', { tool: tool.name });
		} else {
			ctx.logger.error('Tool failed', {
				tool: tool.name,
				category,
				code: classified.code,
			});
		}
		result = ctx.format.error(category, finalMessage, classified.code);
	}

	// Covers both failure routes above: a throw, and a tool that catches the
	// abort itself and returns an error result.
	if (outcome !== 'success' && getRequestSignal()?.aborted === true) {
		outcome = 'cancelled';
	}

	// Echo the resolved wiki back to the caller. Re-wrap via structuredResult
	// rather than mutating structuredContent so the rendered content[0].text
	// stays in sync — a plain mutation would only touch the structured channel.
	// Assumes no wiki-scoped tool emits its own top-level `wiki` field; the
	// spread places the resolved key last, so it would silently override one.
	if (
		resolvedKey !== undefined &&
		!result.isError &&
		typeof result.structuredContent === 'object' &&
		result.structuredContent !== null &&
		!Array.isArray(result.structuredContent)
	) {
		result = structuredResult({ ...result.structuredContent, wiki: resolvedKey });
	}

	emitToolCall(ctx.metrics, {
		toolName: tool.name,
		target: tool.target,
		args,
		started,
		result,
		outcome,
		upstreamStatus,
		errorMessage: errorText,
		caller: getCallerId(),
		wikiKey: resolvedKey ?? ctx.defaultWikiKey,
	});

	return result;
}
