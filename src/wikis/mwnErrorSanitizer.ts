const REDACTED = '[REDACTED]';

const SENSITIVE_HEADER_PATTERN = /^(?:proxy-)?authorization$/i;

function isRecord(x: unknown): x is Record<string, unknown> {
	return x !== null && typeof x === 'object';
}

function isThenable(x: unknown): x is Promise<unknown> {
	if (x === null || typeof x !== 'object') return false;
	if (!('then' in x) || typeof x.then !== 'function') return false;
	if (!('catch' in x) || typeof x.catch !== 'function') return false;
	return true;
}

function redactHeadersObject(obj: unknown): void {
	if (!isRecord(obj)) {
		return;
	}
	const headers = obj.headers;
	if (!isRecord(headers)) {
		return;
	}
	// The headers a request marked sensitive, to keep them off other origins, are credentials too.
	const marked = new Set(
		(Array.isArray(obj.sensitiveHeaders) ? obj.sensitiveHeaders : [])
			.filter((name): name is string => typeof name === 'string')
			.map((name) => name.toLowerCase()),
	);
	for (const key of Object.keys(headers)) {
		if (SENSITIVE_HEADER_PATTERN.test(key) || marked.has(key.toLowerCase())) {
			headers[key] = REDACTED;
		}
	}
}

export function redactAuthorizationHeader(err: unknown, token?: string): void {
	// `isRecord( err )` is redundant at runtime (every Error instance is an object)
	// but lets TS narrow `err` to `Error & Record<string, unknown>` for property indexing below.
	if (!(err instanceof Error) || !isRecord(err)) {
		return;
	}
	redactHeadersObject(err.request);
	redactHeadersObject(err.config);
	if (isRecord(err.response)) {
		redactHeadersObject(err.response.config);
	}
	// replaceAll with a string pattern does literal (non-regex) replacement —
	// do not "refactor" this to a RegExp, which would misbehave on special chars in the token.
	if (token && typeof err.message === 'string' && err.message.includes(token)) {
		err.message = err.message.replaceAll(token, REDACTED);
	}
	if (token && typeof err.stack === 'string' && err.stack.includes(token)) {
		err.stack = err.stack.replaceAll(token, REDACTED);
	}
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
	return (
		value !== null &&
		typeof value === 'object' &&
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- predicate body's required cast to inspect Symbol.asyncIterator
		typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function'
	);
}

// Wrap an async iterable (e.g. mwn's *Gen methods, which return AsyncGenerators
// — both iterable and iterator) so rejections from .next() / .return() / .throw()
// during iteration go through the same redaction path as rejections from
// Promise-returning methods.
function wrapAsyncIterable<T>(
	iter: AsyncIterable<T>,
	token: string | undefined,
): AsyncIterableIterator<T> {
	const inner = iter[Symbol.asyncIterator]();
	const sanitise = <R>(p: Promise<R>): Promise<R> =>
		p.catch((err: unknown) => {
			redactAuthorizationHeader(err, token);
			throw err;
		});
	const wrapped: AsyncIterableIterator<T> = {
		[Symbol.asyncIterator](): AsyncIterableIterator<T> {
			return wrapped;
		},
		next: (...args) => sanitise(inner.next(...args)),
		return: inner.return ? (value) => sanitise(inner.return!(value)) : undefined,
		throw: inner.throw ? (e) => sanitise(inner.throw!(e)) : undefined,
	};
	return wrapped;
}

export function wrapMwnErrors<T extends object>(target: T, token?: string): T {
	return new Proxy(target, {
		get(obj, prop, receiver): unknown {
			const value = Reflect.get(obj, prop, receiver);
			if (typeof value !== 'function') {
				return value;
			}
			return function (this: unknown, ...args: unknown[]): unknown {
				try {
					// Called with the receiver, not rebound to the raw target. Rebinding
					// would make this wrapper non-composable: mwn reaches its own methods
					// through `this`, so sending `this` back to the bare object cuts out
					// any proxy layered outside this one — which is how a per-request
					// concern such as the cancellation signal silently stops applying.
					const result =
						// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Reflect.get returns unknown; the trapped property is the original function
						(value as (...a: unknown[]) => unknown).apply(this ?? obj, args);
					if (isThenable(result)) {
						return result.catch((err: unknown) => {
							redactAuthorizationHeader(err, token);
							throw err;
						});
					}
					if (isAsyncIterable(result)) {
						return wrapAsyncIterable(result, token);
					}
					return result;
				} catch (err) {
					redactAuthorizationHeader(err, token);
					throw err;
				}
			};
		},
	});
}
