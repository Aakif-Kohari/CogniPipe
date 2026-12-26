/**
 * @module json
 *
 * JSON encoding for values produced by workflow steps, which are not guaranteed to be JSON-safe.
 */
import { inspect } from 'node:util';

/** True for `{}` literals and `Object.create(null)` objects, from any realm. */
function isPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto === null) {
    return true;
  }
  // Only a real Object.prototype has these; any other null-rooted object may carry data.
  return Object.getPrototypeOf(proto) === null && Object.hasOwn(proto as object, 'isPrototypeOf');
}

/**
 * Encodes `value` as indented JSON, refusing to change or drop data silently.
 * As with `JSON.stringify`, `undefined` properties, symbol keys and non-enumerable properties are
 * omitted, and `-0` is written as `0`.
 *
 * @throws {TypeError} If the value holds a BigInt, a circular reference, a non-finite number,
 *   an invalid Date, a function, a symbol, an `undefined` array entry, or any object that is not
 *   an array or a plain object after `toJSON()` (such as a Map, RegExp, Error or class instance).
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
        (typeof encoded === 'object' &&
          encoded !== null &&
          !Array.isArray(encoded) &&
          !isPlainObject(encoded));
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
