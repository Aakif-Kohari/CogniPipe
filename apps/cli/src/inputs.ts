/**
 * @module inputs
 *
 * Pure helpers that turn `--input key=value` flags and `--input-file` values into the typed
 * `inputs` object `WorkflowExecutor.run()` expects. Only the CLI parses text. Defaults, required
 * inputs and `enum` are left to the engine, which checks them before the first step runs.
 *
 * Known limitation: `{{ inputs.x }}` is converted with `String()` like every interpolation, so an
 * input used as the entire value of a numeric or boolean node setting arrives as text (`'42'`).
 */

import { CogniPipeError, COGNIPIPE_ERROR_CODES, describeReceived } from '@cognipipe/core';
import type { InputProblem } from '@cognipipe/core';
import type { WorkflowInputConfig, WorkflowInputType } from '@cognipipe/types';

/** Plain decimal notation, with an optional sign and exponent. No hex, blanks or `Infinity`. */
const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Redacted and bounded copy of caller-supplied text. */
function safeText(text: string): string {
  return String(describeReceived(text));
}

/**
 * Splits a `--input` flag on the first `=` only.
 *
 * @returns The key and value, or `undefined` when there is no `=` or the key is empty.
 *
 * @example
 * ```typescript
 * splitInputFlag('q=a=b'); // → { key: 'q', value: 'a=b' }
 * ```
 */
export function splitInputFlag(flag: string): { key: string; value: string } | undefined {
  const equals = flag.indexOf('=');
  return equals > 0 ? { key: flag.slice(0, equals), value: flag.slice(equals + 1) } : undefined;
}

/**
 * Converts a flag string or a JSON value to the declared type.
 *
 * @returns The typed value, or `undefined` when `raw` cannot be converted.
 *
 * @example
 * ```typescript
 * coerceInputValue('42', 'number'); // → 42
 * coerceInputValue('yes', 'boolean'); // → undefined
 * ```
 */
export function coerceInputValue(
  raw: unknown,
  type: WorkflowInputType,
): string | number | boolean | undefined {
  if (type === 'string') {
    return typeof raw === 'string' ? raw : undefined;
  }
  if (type === 'boolean') {
    if (typeof raw === 'boolean') {
      return raw;
    }
    return raw === 'true' ? true : raw === 'false' ? false : undefined;
  }
  const isNumeric =
    typeof raw === 'number' || (typeof raw === 'string' && DECIMAL_NUMBER.test(raw));
  const value = isNumeric ? Number(raw) : NaN;
  return Number.isFinite(value) ? value : undefined;
}

/** What to type instead, for each declared type. */
const EXPECTED: Record<WorkflowInputType, string> = {
  string: 'a string',
  number: 'a finite decimal number such as 42 or -3.5',
  boolean: 'exactly true or false',
};

/**
 * Merges `--input-file` values with `--input` flags (flags win, and later flags win), rejects
 * undeclared keys and converts every value to its declared type.
 *
 * @param declared - The workflow's `inputs` block, or `{}` when it has none.
 * @param flags - `--input` values in the order they were passed.
 * @param fileValues - The object read from `--input-file`.
 * @returns The typed values that were provided. Defaults are not added here.
 * @throws {CogniPipeError} WORKFLOW_INPUT_INVALID listing every problem at once.
 *
 * @example
 * ```typescript
 * resolveCliInputs({ n: { type: 'number' } }, ['n=1'], {}); // → { n: 1 }
 * ```
 */
export function resolveCliInputs(
  declared: Record<string, WorkflowInputConfig>,
  flags: readonly string[],
  fileValues: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const problems: InputProblem[] = [];
  // A Map keeps every key, including "__proto__", as an ordinary entry.
  const merged = new Map<string, unknown>(Object.entries(fileValues));
  for (const flag of flags) {
    const pair = splitInputFlag(flag);
    if (pair === undefined) {
      // The text is not echoed: with no key, it may be a pasted token.
      problems.push({
        name: '--input',
        reason: 'An --input value is not in key=value form. Use --input name=value.',
      });
      continue;
    }
    merged.set(pair.key, pair.value);
  }

  const names = Object.keys(declared).map(name => `"${safeText(name)}"`);
  const declaredList = names.length > 0 ? names.join(', ') : '(none)';
  const resolved: Array<[string, string | number | boolean]> = [];
  for (const [key, raw] of merged) {
    const name = safeText(key);
    const config = Object.hasOwn(declared, key) ? declared[key] : undefined;
    if (config === undefined) {
      problems.push({
        name,
        reason: `Input "${name}" is not declared in this workflow. Declared inputs: ${declaredList}.`,
      });
      continue;
    }
    const value = coerceInputValue(raw, config.type);
    if (value === undefined) {
      const received = String(JSON.stringify(describeReceived(raw)));
      problems.push({
        name,
        reason: `Input "${name}" must be ${EXPECTED[config.type]}, but received ${received}.`,
      });
      continue;
    }
    resolved.push([key, value]);
  }

  if (problems.length > 0) {
    throw new CogniPipeError(
      `Workflow inputs are invalid: ${problems.map(problem => problem.reason).join(' ')}`,
      { code: COGNIPIPE_ERROR_CODES.WORKFLOW_INPUT_INVALID, context: { problems } },
    );
  }
  return Object.fromEntries(resolved);
}
