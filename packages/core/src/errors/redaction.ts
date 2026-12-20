/**
 * @module redaction
 *
 * Shared helpers for echoing untrusted text and rejected values into error
 * messages, `CogniPipeError.context`, and `.cause` chains.
 *
 * Every helper here exists to stop one of two failure modes:
 *   1. A secret (an API token, a credential-bearing header, a password inside a
 *      URL) being copied verbatim into a log line, an error message, or `context`.
 *   2. An arbitrarily large value (a piped-in response body, a whole workflow
 *      object) flooding terminal output and CI logs.
 *
 * Nothing in this module throws. Every helper is safe to call from inside a
 * `catch` block, including on hostile values such as a revoked `Proxy`.
 *
 * This module lives in `@cognipipe/core` rather than `@cognipipe/sdk` because
 * `WorkflowValidator` needs it and `core` must never depend on `sdk`. It is
 * re-exported from `@cognipipe/sdk` so node authors import it from one place.
 */

/** Default bound for a rejected value echoed into `CogniPipeError.context.received`. */
export const MAX_RECEIVED_STRING_CHARS = 80;

/** Default bound for external text (a response body, a network error) echoed into an error. */
export const MAX_ERROR_TEXT_CHARS = 500;

/** Substituted for every occurrence of a known secret. */
const REDACTED = '[redacted]';

/** Bound for an error's `name` / `code`, which are labels rather than payloads. */
const MAX_LABEL_CHARS = 64;

/** `user:password@` at the start of a URL. Anchored, so matching stays linear on huge strings. */
const URL_USERINFO = /^(\s*[a-z][a-z0-9+.-]*:\/\/)[^/?#\\]*@/i;

/** Query or fragment of a string that starts like a URL. */
const URL_QUERY = /^(\s*[a-z][a-z0-9+.-]*:\/\/[^?#\s]*)[?#][\s\S]*$/i;

/** Substituted when a value cannot be converted to text (for example a null-prototype object). */
const UNPRINTABLE = '[unprintable value]';

/** `String(value)` that never throws. */
function toText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  try {
    return String(value);
  } catch {
    return UNPRINTABLE;
  }
}

/**
 * Truncates `value` to `maxChars`, appending a marker stating how much was hidden.
 * Values already within the bound are returned unchanged, so short scalars stay
 * byte-identical in error messages and existing assertions keep working.
 *
 * @param value - Text to bound. A non-string (an untyped caller, a thrown value whose `message`
 *   is not a string) is converted with `String()`; a value that cannot be converted becomes
 *   `[unprintable value]`. This function never throws.
 * @param maxChars - Maximum characters to keep. Non-finite or < 1 falls back to
 *   {@link MAX_RECEIVED_STRING_CHARS}.
 *
 * @example
 * ```typescript
 * excerpt('short');         // → 'short'
 * excerpt('x'.repeat(200)); // → 'xxx… [truncated, 120 more characters]'
 * ```
 */
export function excerpt(value: unknown, maxChars: number = MAX_RECEIVED_STRING_CHARS): string {
  const limit =
    Number.isFinite(maxChars) && maxChars >= 1 ? Math.floor(maxChars) : MAX_RECEIVED_STRING_CHARS;
  const text = toText(value);

  if (text.length <= limit) {
    return text;
  }

  return `${text.slice(0, limit)}… [truncated, ${text.length - limit} more characters]`;
}

/**
 * Replaces every occurrence of each secret in `text` with `[redacted]`.
 *
 * Matches are located against the ORIGINAL text and overlapping ranges are merged before one
 * pass builds the output. Sequential replacement leaks on overlaps: with `['abcdefgh',
 * 'efghZZZZ']` on `'abcdefghZZZZ'`, replacing either needle first destroys the other's match and
 * leaves a suffix behind. `indexOf` is used instead of a RegExp, so there is no escaping rule to
 * get wrong and no ReDoS surface. Empty entries are skipped so an unset environment variable can
 * never blank out the whole message.
 *
 * @param text - Text that may contain a secret.
 * @param secrets - Literal secret values to remove. Non-string entries are ignored.
 *
 * @example
 * ```typescript
 * redactSecrets('Bearer abc123 rejected', ['abc123']); // → 'Bearer [redacted] rejected'
 * ```
 */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  const needles = secrets.filter(
    (secret): secret is string => typeof secret === 'string' && secret.length > 0,
  );

  const ranges: Array<[number, number]> = [];
  for (const needle of needles) {
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
      ranges.push([at, at + needle.length]);
    }
  }
  if (ranges.length === 0) {
    return text;
  }
  ranges.sort((a, b) => a[0] - b[0]);

  const merged: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    if (last !== undefined && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }

  let out = '';
  let cursor = 0;
  for (const [start, end] of merged) {
    out += text.slice(cursor, start) + REDACTED;
    cursor = end;
  }
  return out + text.slice(cursor);
}

/**
 * Redacts secrets from `text`, then bounds its length. The order matters.
 *
 * Redacting first is deliberate: truncating first can cut a token in half, and the
 * surviving prefix no longer matches the secret, so it would escape redaction.
 *
 * @param text - External text (response body, network error message).
 * @param secrets - Literal secret values to remove before truncating.
 * @param maxChars - Maximum characters to keep. Defaults to {@link MAX_ERROR_TEXT_CHARS}.
 *
 * @example
 * ```typescript
 * boundedErrorText(responseBody, [token]); // safe to put in an error message
 * ```
 */
export function boundedErrorText(
  text: string,
  secrets: readonly string[] = [],
  maxChars: number = MAX_ERROR_TEXT_CHARS,
): string {
  return excerpt(redactSecrets(text, secrets), maxChars);
}

/**
 * Reduces a rejected value to something safe to store in `CogniPipeError.context`.
 *
 * Contract:
 * - `null` / `undefined` pass through unchanged.
 * - Short strings, finite numbers and booleans pass through unchanged, so a message
 *   like `Received: 123` reads exactly as it did before.
 * - Long strings are excerpted to `maxChars`.
 * - A string that starts with a URL has `user:password@`, the query and the fragment replaced.
 * - `NaN` / `Infinity` / `bigint` / `symbol` become strings (not JSON-serialisable).
 * - Arrays become `[Array(length=N)]`; other objects become `[ConstructorName]`
 *   (`[Object]` for plain and null-prototype objects). Contents are never copied.
 * - A value that throws on inspection (a revoked `Proxy`) becomes `[uninspectable]`.
 *
 * The result is always JSON-serialisable, which `CogniPipeError.toJSON()` requires.
 *
 * @param value - The raw rejected value recovered from the failing schema path.
 * @param maxChars - Bound applied to string values.
 *
 * @example
 * ```typescript
 * describeReceived(123);                       // → 123
 * describeReceived({ token: 'super-secret' }); // → '[Object]'
 * describeReceived('sk-' + 'x'.repeat(500));   // → excerpted string
 * ```
 */
export function describeReceived(
  value: unknown,
  maxChars: number = MAX_RECEIVED_STRING_CHARS,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  switch (typeof value) {
    case 'string':
      return excerpt(
        value.replace(URL_USERINFO, `$1${REDACTED}@`).replace(URL_QUERY, `$1?${REDACTED}`),
        maxChars,
      );
    case 'number':
      return Number.isFinite(value) ? value : String(value);
    case 'boolean':
      return value;
    case 'bigint':
      return excerpt(`${value.toString()}n`, maxChars);
    case 'symbol':
      return excerpt(value.toString(), maxChars);
    case 'function':
      return '[function]';
    default:
      break;
  }

  try {
    if (Array.isArray(value)) {
      // A hostile Proxy can report any `length`, so only a genuine non-negative integer is echoed.
      const length: unknown = value.length;
      return typeof length === 'number' && Number.isSafeInteger(length) && length >= 0
        ? `[Array(length=${length})]`
        : '[Array]';
    }

    const proto: unknown = Object.getPrototypeOf(value);
    const ctor =
      proto !== null && typeof proto === 'object'
        ? (proto as { constructor?: unknown }).constructor
        : undefined;
    const name =
      typeof ctor === 'function' && typeof ctor.name === 'string' && ctor.name.length > 0
        ? ctor.name
        : 'Object';

    return `[${excerpt(name, maxChars)}]`;
  } catch {
    // A revoked Proxy throws on any inspection, including Array.isArray().
    return '[uninspectable]';
  }
}

/** Reads a property without tripping a revoked Proxy or a throwing getter. */
function readProperty(value: unknown, key: string): unknown {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return undefined;
  }

  try {
    return (value as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

/** Reads a string-valued property, or `undefined` when absent or not a string. */
function readString(value: unknown, key: string): string | undefined {
  const found = readProperty(value, key);
  return typeof found === 'string' ? found : undefined;
}

/**
 * Builds the value to attach as `CogniPipeError.cause`: a **new** `Error` whose
 * message is redacted and bounded, preserving the original `name` and any string
 * `code` (also looked up on the nested `cause`, where Node puts `ECONNREFUSED`
 * and friends).
 *
 * The original error is deliberately **not** re-attached. `util.inspect()` and most
 * loggers print the whole `.cause` chain, so keeping the original would relocate the
 * leak rather than remove it.
 *
 * Duck-typed rather than `instanceof Error` so an error crossing a realm boundary
 * (worker, vm) is still sanitised instead of silently dropped.
 *
 * @param err - The caught value.
 * @param secrets - Literal secret values to remove from the message, name and code.
 * @param maxChars - Bound applied to the message.
 * @returns A sanitised `Error`, or `undefined` when `err` is not error-like.
 *
 * @example
 * ```typescript
 * throw new CogniPipeError('Request failed.', {
 *   code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
 *   cause: sanitizeCause(err, [token]),
 * });
 * ```
 */
export function sanitizeCause(
  err: unknown,
  secrets: readonly string[] = [],
  maxChars: number = MAX_ERROR_TEXT_CHARS,
): Error | undefined {
  const message = readString(err, 'message');
  if (message === undefined) {
    return undefined;
  }

  const sanitized = new Error(boundedErrorText(message, secrets, maxChars));

  const name = readString(err, 'name');
  if (name !== undefined && name.length > 0) {
    sanitized.name = excerpt(redactSecrets(name, secrets), MAX_LABEL_CHARS);
  }

  const code = readString(err, 'code') ?? readString(readProperty(err, 'cause'), 'code');
  if (code !== undefined && code.length > 0) {
    Object.defineProperty(sanitized, 'code', {
      value: excerpt(redactSecrets(code, secrets), MAX_LABEL_CHARS),
      enumerable: true,
    });
  }

  return sanitized;
}
