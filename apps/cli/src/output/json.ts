/**
 * @module json
 *
 * JSON encoding for values produced by workflow steps, which are not guaranteed to be JSON-safe.
 */
import { inspect } from 'node:util';

/**
 * Encodes `value` as indented JSON, refusing to change or drop data silently.
 * An `undefined` object property is omitted, as with `JSON.stringify`.
 *
 * @throws {TypeError} If the value holds a BigInt, a circular reference, a non-finite number,
 *   an invalid Date, a function, a symbol, a Map, a Set or an `undefined` array entry.
 */
export function toStrictJson(value: unknown): string {
  return JSON.stringify(
    value,
    function (this: Record<string, unknown>, key: string, encoded: unknown) {
      const original = this[key];
      const lossy =
        typeof encoded === 'function' ||
        typeof encoded === 'symbol' ||
        (typeof encoded === 'number' && !Number.isFinite(encoded)) ||
        (encoded === undefined && (original !== undefined || Array.isArray(this))) ||
        (encoded === null && original !== null) ||
        encoded instanceof Map ||
        encoded instanceof Set;
      if (lossy) {
        throw new TypeError('The value cannot be represented as JSON without losing data');
      }
      return encoded;
    },
    2,
  );
}

/** Formats `value` for the terminal: JSON when it is lossless, otherwise Node's `inspect()`. */
export function formatForConsole(value: unknown): string {
  try {
    return toStrictJson(value);
  } catch {
    return inspect(value, { depth: 10 });
  }
}
