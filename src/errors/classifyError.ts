import { CredentialResolutionError } from './credentialResolutionError.ts';
import { WikiTimeoutError } from './wikiTimeoutError.ts';

export type ErrorCategory =
	| 'not_found'
	| 'permission_denied'
	| 'invalid_input'
	| 'conflict'
	| 'upstream_failure'
	| 'rate_limited'
	| 'authentication';

/**
 * A failure classified where it was raised, such as by a pack's own transport
 * rather than mwn. Thrown like any other failure, so the caller and the logs
 * see it the way they see every tool's.
 */
export class ClassifiedError extends Error {
	public constructor(
		public readonly category: ErrorCategory,
		message: string,
		public readonly upstreamStatus?: number,
	) {
		super(message);
		this.name = 'ClassifiedError';
	}
}

const MW_CODE_TO_CATEGORY: Record<string, ErrorCategory> = {
	// not_found
	missingtitle: 'not_found',
	nosuchrevid: 'not_found',
	nosuchsection: 'not_found',
	nofile: 'not_found',
	// A protection other than create on a title that does not exist.
	'missingtitle-createonly': 'not_found',
	// permission_denied
	permissiondenied: 'permission_denied',
	protectedpage: 'permission_denied',
	protectedtitle: 'permission_denied',
	cascadeprotected: 'permission_denied',
	cantcreate: 'permission_denied',
	cantmove: 'permission_denied',
	'cantmove-anon': 'permission_denied',
	readapidenied: 'permission_denied',
	writeapidenied: 'permission_denied',
	blocked: 'permission_denied',
	autoblocked: 'permission_denied',
	'abusefilter-disallowed': 'permission_denied',
	'abusefilter-warning': 'permission_denied',
	// Editing a namespace listed in $wgNamespaceProtection without the required
	// right. Core emits namespaceprotected (or protectedinterface for MediaWiki:);
	// older versions use the protectednamespace spellings. Match all four.
	protectednamespace: 'permission_denied',
	'protectednamespace-interface': 'permission_denied',
	namespaceprotected: 'permission_denied',
	protectedinterface: 'permission_denied',
	// invalid_input
	invalidtitle: 'invalid_input',
	invalidparammix: 'invalid_input',
	badvalue: 'invalid_input',
	baddatatype: 'invalid_input',
	paramempty: 'invalid_input',
	badtags: 'invalid_input',
	baduser: 'invalid_input',
	selfmove: 'invalid_input',
	immobilenamespace: 'invalid_input',
	nonfilenamespace: 'invalid_input',
	filetypemismatch: 'invalid_input',
	toomanyvalues: 'invalid_input',
	'protect-invalidaction': 'invalid_input',
	'protect-invalidlevel': 'invalid_input',
	invalidexpiry: 'invalid_input',
	pastexpiry: 'invalid_input',
	'create-titleexists': 'invalid_input',
	// conflict
	editconflict: 'conflict',
	articleexists: 'conflict',
	fileexists: 'conflict',
	'fileexists-no-change': 'conflict',
	// authentication
	notloggedin: 'authentication',
	badtoken: 'authentication',
	mustbeloggedin: 'authentication',
	assertuserfailed: 'authentication',
	assertbotfailed: 'authentication',
	// An expired or otherwise invalid OAuth access token: MediaWiki's OAuth
	// extension rejects the request with this code. Classifying it as
	// authentication (not upstream_failure) lets OAuth-aware callers tell a dead
	// token apart from a genuine upstream fault and start a token refresh.
	'mwoauth-invalid-authorization': 'authentication',
	// rate_limited
	ratelimited: 'rate_limited',
	// upstream_failure (explicit; unknown codes also fall through here)
	readonly: 'upstream_failure',
	// The one code this server issues rather than the wiki; listed so the
	// pack-collision check covers it too.
	'request-timeout': 'upstream_failure',
};

// Code families the wiki numbers per case, matched by prefix rather than by
// exact value.
const CODE_PREFIX_PATTERNS: readonly (readonly [RegExp, ErrorCategory])[] = [
	[/^internal_api_error_/, 'upstream_failure'],
];

// mwn sometimes surfaces codes only inside the error message, not on .code.
// These patterns infer a canonical code from the message, which then routes
// through MW_CODE_TO_CATEGORY.
const MESSAGE_FALLBACK_PATTERNS: readonly (readonly [RegExp, string])[] = [
	[/\bmissingtitle\b/i, 'missingtitle'],
	[/\bnosuchrevid\b/i, 'nosuchrevid'],
	[/\bnosuchsection\b/i, 'nosuchsection'],
	[/\beditconflict\b/i, 'editconflict'],
	[/\bratelimited\b/i, 'ratelimited'],
];

/**
 * Error codes an extension adds to the action API's vocabulary, supplied by the
 * packs rather than listed here, so a pack owns the codes only it can produce.
 */
export interface ExtensionErrorVocabulary {
	codes: Readonly<Record<string, ErrorCategory>>;
	prefixes: readonly (readonly [RegExp, ErrorCategory])[];
}

const NO_EXTENSION_CODES: ExtensionErrorVocabulary = { codes: {}, prefixes: [] };

// Own keys only: a code that names an Object.prototype member, such as
// `constructor`, would otherwise read as a category.
function categoryOf(
	vocabulary: Readonly<Record<string, ErrorCategory>>,
	code: string,
): ErrorCategory | undefined {
	return Object.hasOwn(vocabulary, code) ? vocabulary[code] : undefined;
}

export function classifyError(
	err: unknown,
	extensions: ExtensionErrorVocabulary = NO_EXTENSION_CODES,
): { category: ErrorCategory; code?: string } {
	if (err instanceof ClassifiedError) {
		return { category: err.category };
	}
	if (err instanceof CredentialResolutionError) {
		return { category: 'authentication' };
	}
	// Carries no `code` of its own, so it would otherwise reach the caller as a
	// bare upstream_failure.
	if (err instanceof WikiTimeoutError) {
		return { category: 'upstream_failure', code: 'request-timeout' };
	}
	if (err !== null && typeof err === 'object') {
		// Refused at the HTTP level, so it carries no MediaWiki error code.
		if ((err as { response?: { status?: unknown } }).response?.status === 401) {
			return { category: 'authentication' };
		}
		const code = (err as { code?: unknown }).code;
		if (typeof code === 'string') {
			// Core first: a pack cannot reinterpret a code the wiki already defines,
			// and registration rejects an overlap before it could try.
			const mapped = categoryOf(MW_CODE_TO_CATEGORY, code) ?? categoryOf(extensions.codes, code);
			if (mapped) {
				return { category: mapped, code };
			}
			for (const [pattern, category] of [...CODE_PREFIX_PATTERNS, ...extensions.prefixes]) {
				if (pattern.test(code)) {
					return { category, code };
				}
			}
		}
		const message = (err as { message?: unknown }).message;
		if (typeof code !== 'string' && typeof message === 'string') {
			for (const [pattern, inferredCode] of MESSAGE_FALLBACK_PATTERNS) {
				if (pattern.test(message)) {
					return {
						category: MW_CODE_TO_CATEGORY[inferredCode],
						code: inferredCode,
					};
				}
			}
		}
	}
	return { category: 'upstream_failure' };
}

export class ErrorClassifier {
	public constructor(private readonly extensions: ExtensionErrorVocabulary) {}

	public classify(err: unknown): { category: ErrorCategory; code?: string } {
		return classifyError(err, this.extensions);
	}
}

/** The core vocabulary, for the registration check that keeps packs out of it. */
export function coreErrorCodes(): Readonly<Record<string, ErrorCategory>> {
	return MW_CODE_TO_CATEGORY;
}
