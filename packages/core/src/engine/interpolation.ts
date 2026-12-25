/**
 * @module interpolation
 *
 * Pure functions for resolving dot-notation paths, context paths and
 * `{{ expression }}` template tokens against an ExecutionContext store. None of
 * them holds state, so all are safe to call concurrently across step executions.
 */

import type { IExecutionContext } from '@cognipipe/types';
import { CogniPipeError } from '../errors/CogniPipeError.js';
import { COGNIPIPE_ERROR_CODES } from '../errors/errorCodes.js';
import { describeReceived, excerpt } from '../errors/redaction.js';

/**
 * Matches `{{ expression }}` tokens, capturing the raw inner content.
 *
 * Deliberately does NOT use `\s*` around the capture group. `\s` is a subset
 * of `[^}]`, so pairing `\s*` with `([^}]+?)` lets the engine split a run of
 * whitespace between the two in exponentially many ways — a classic
 * polynomial/exponential ReDoS shape (CWE-1333) triggered by unterminated
 * input like `"{{" + " ".repeat(n)`. A single unambiguous `[^}]+` is linear
 * regardless of input shape. Leading/trailing whitespace inside the token is
 * still trimmed below via `.trim()`, so behaviour for well-formed input is
 * unchanged.
 */
const TOKEN_PATTERN = /{{([^{}]+)}}/g;

/**
 * Resolves a dot-notation path string against a nested object.
 * Supports array index notation (`"users[0].name"`) and hyphenated
 * segment names (`"fetch-issues.output"`).
 *
 * Array notation is normalised before splitting: `"items[0].name"` becomes
 * `"items.0.name"`, then split on `.`. Empty segments after normalisation
 * are filtered out.
 *
 * Returns `undefined` at any point a segment does not exist — callers decide
 * whether to throw. Never throws on missing paths. Inherited methods and an
 * inherited `__proto__` count as missing.
 *
 * @param obj  - The root object to traverse.
 * @param path - Dot-notation path (e.g. `"fetch-issues.output.users[0].email"`).
 *               An empty string returns `obj` itself.
 * @returns The resolved value, or `undefined` if any segment is missing.
 *
 * @example
 * ```typescript
 * resolveDotPath(
 *   { 'fetch-issues': { output: { users: [{ name: 'Alice' }] } } },
 *   'fetch-issues.output.users[0].name',
 * );
 * // → 'Alice'
 * ```
 */
export function resolveDotPath(obj: unknown, path: string): unknown {
  if (path === '') {
    return obj;
  }

  // Normalise array index notation: "items[0].name" -> "items.0.name"
  const segments = path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(segment => segment.length > 0);

  let current: unknown = obj;

  for (const segment of segments) {
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    // Bracket notation supports hyphenated keys like "fetch-issues".
    const record = current as Record<string, unknown>;
    const next = record[segment];
    // Never hand out inherited methods (constructor, toString, map) or the prototype itself.
    if (
      !Object.hasOwn(record, segment) &&
      (segment === '__proto__' || typeof next === 'function')
    ) {
      return undefined;
    }
    current = next;
  }

  return current;
}

/**
 * Splits a context path at its first `.`, `[` or `]` into the root context key
 * and the remaining path inside that key's value.
 */
function splitContextPath(path: string): { rootKey: string; remainderPath: string } {
  const separatorIndex = path.search(/[.[\]]/);
  if (separatorIndex === -1) {
    return { rootKey: path, remainderPath: '' };
  }
  return {
    rootKey: path.slice(0, separatorIndex),
    remainderPath: path.slice(separatorIndex).replace(/^\./, ''),
  };
}

/**
 * Reads a context path and returns the raw value, without converting it to a string.
 * Uses the same path grammar as `{{ }}` interpolation: the root context key runs up to the
 * first `.` or `[`, and the rest is resolved with {@link resolveDotPath}.
 *
 * Never throws on a missing path.
 *
 * @param ctx  - The ExecutionContext to read from.
 * @param path - Context path without braces, e.g. `"steps.fetch-issues.output.users[0]"`.
 * @returns The value at `path`, or `undefined` if the root key is missing or `null`, or if
 *   any later segment does not exist. A `null` found below the root is returned as `null`.
 *
 * @example
 * ```typescript
 * // ctx store: { steps: { 'fetch-issues': { output: { count: 42 } } } }
 * resolveContextPath(ctx, 'steps.fetch-issues.output.count');
 * // → 42 (a number, not '42')
 * ```
 */
export function resolveContextPath(ctx: IExecutionContext, path: string): unknown {
  const { rootKey, remainderPath } = splitContextPath(path);
  const storedValue = ctx.get(rootKey);
  if (storedValue === undefined || storedValue === null) {
    return undefined;
  }
  return resolveDotPath(storedValue, remainderPath);
}

/**
 * Replaces all `{{ expression }}` tokens in `template` by resolving each
 * expression against the provided `context`.
 *
 * Expression format: `{{ rootKey.optional.dot.path }}` where `rootKey` is a
 * top-level key in the context store. Whitespace inside `{{ }}` is trimmed.
 *
 * The canonical format for step outputs is `{{ steps.<step-name>.<path> }}`
 * because the executor stores all step results under the `steps` key:
 * `{ steps: { 'fetch-issues': { output: { ... } } } }`.
 *
 * Resolved values are coerced to strings via `String()`. Objects and arrays
 * are serialized as JSON strings to prevent `[object Object]` coercion.
 * A string containing no `{{ }}` tokens is returned unchanged.
 *
 * @param template - A string potentially containing `{{ expr }}` tokens.
 * @param context  - The ExecutionContext to resolve expressions against.
 * @returns The fully resolved string.
 * @throws {CogniPipeError} INTERPOLATION_ERROR — if any expression resolves
 *   to `undefined`, `null`, or the expression is empty, or if the value
 *   cannot be serialized to JSON.
 *
 * @example
 * ```typescript
 * // ctx store: { steps: { 'fetch-issues': { output: { count: 42 } } } }
 * resolveTemplate('Found {{ steps.fetch-issues.output.count }} issues', ctx);
 * // → 'Found 42 issues'
 * ```
 */
export function resolveTemplate(template: string, context: IExecutionContext): string {
  return template.replace(TOKEN_PATTERN, (_fullMatch, rawExpression: string) => {
    const expression = rawExpression.trim();

    if (expression === '') {
      throw new CogniPipeError(
        'Context interpolation failed: "{{ }}" contains an empty expression. Reference a context path such as "{{ steps.fetch-data.output }}".',
        {
          code: COGNIPIPE_ERROR_CODES.INTERPOLATION_ERROR,
        },
      );
    }

    const { rootKey, remainderPath } = splitContextPath(expression);
    // The token comes from the workflow file, so mask URL credentials before echoing any of it.
    // `context` keeps the full length; messages are bounded with excerpt().
    const redact = (text: string): string =>
      String(describeReceived(text, Number.MAX_SAFE_INTEGER));
    const shown = {
      expression: redact(expression),
      rootKey: redact(rootKey),
      remainderPath: redact(remainderPath),
    };

    const storedValue = context.get(rootKey);

    if (storedValue === undefined || storedValue === null) {
      throw new CogniPipeError(
        `Context interpolation failed: "{{ ${excerpt(shown.expression)} }}" — key "${excerpt(shown.rootKey)}" is not in the context or resolved to null. Ensure the referenced step ran before this one.`,
        {
          code: COGNIPIPE_ERROR_CODES.INTERPOLATION_ERROR,
          context: { expression: shown.expression, rootKey: shown.rootKey },
        },
      );
    }

    const resolvedValue = resolveDotPath(storedValue, remainderPath);

    if (resolvedValue === undefined || resolvedValue === null) {
      throw new CogniPipeError(
        `Context interpolation failed: "{{ ${excerpt(shown.expression)} }}" — path "${excerpt(shown.remainderPath)}" could not be resolved on the stored value or resolved to null. Check the path against the producing step's output.`,
        {
          code: COGNIPIPE_ERROR_CODES.INTERPOLATION_ERROR,
          context: shown,
        },
      );
    }

    if (typeof resolvedValue !== 'object') {
      return String(resolvedValue);
    }

    // Objects/arrays would become "[object Object]" / "a,b" via String(); embed them as JSON.
    let json: string | undefined;
    let cause: Error | undefined;
    try {
      json = JSON.stringify(resolvedValue);
    } catch (err) {
      cause = err instanceof Error ? err : undefined;
    }
    if (json === undefined) {
      throw new CogniPipeError(
        `Context interpolation failed: "{{ ${excerpt(shown.expression)} }}" — the resolved value could not be serialized to JSON (circular reference, BigInt, or a toJSON() that threw or returned nothing). Return a plain JSON-serializable value from the step.`,
        {
          code: COGNIPIPE_ERROR_CODES.INTERPOLATION_ERROR,
          context: shown,
          cause,
        },
      );
    }
    return json;
  });
}
