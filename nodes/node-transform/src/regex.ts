/**
 * @module regex
 *
 * Regular-expression extraction with hard safety limits, for TransformNode's
 * `regexExtract` operation. The pattern is written by the workflow author; the input is
 * treated as untrusted.
 *
 * - Pattern length, input size, flags and time limit are validated before matching.
 * - Matching runs in a reusable `node:vm` context under `timeout`, which interrupts
 *   catastrophic backtracking.
 * - `all` mode is capped and always advances past an empty match.
 * - The total size of the returned text is capped, because capture groups inside a
 *   lookahead can return far more text than the input holds.
 * - Results leave the context as a JSON string and are parsed in the main realm.
 */

import vm from 'node:vm';
import { CogniPipeError, COGNIPIPE_ERROR_CODES } from '@cognipipe/core';

/** Maximum pattern length, in characters. */
export const REGEX_MAX_PATTERN_LENGTH = 500;
/** Maximum input size: 1 MB of UTF-8. */
export const REGEX_MAX_INPUT_BYTES = 1_048_576;
/** Maximum matches in `all` mode. */
export const REGEX_MAX_MATCHES = 10_000;
/** Maximum total characters of matched text a single call may return. */
export const REGEX_MAX_OUTPUT_CHARS = 4_194_304;
/** Smallest accepted `timeoutMs`. */
export const REGEX_MIN_TIMEOUT_MS = 10;
/** Largest accepted `timeoutMs`. */
export const REGEX_MAX_TIMEOUT_MS = 1000;
/** `timeoutMs` used when none is given. */
export const REGEX_DEFAULT_TIMEOUT_MS = 100;

/** Options for {@link extractRegex}. */
export interface RegexOptions {
  /** Regular-expression source, at most 500 characters. */
  pattern: string;
  /** Any of `gimsu`, each at most once. */
  flags?: string;
  /** `first` (default) or `all`. */
  mode?: 'first' | 'all';
  /** Capture group to return instead of the full match: index (0 = full match) or name. */
  group?: number | string;
  /** Time limit in milliseconds, 10 to 1000. Default 100. */
  timeoutMs?: number;
}

/** Result of `first` mode. */
export interface RegexFirstResult {
  matched: boolean;
  result: string | null;
  groups: Record<string, string | null>;
}

/** Result of `all` mode. */
export interface RegexAllResult {
  count: number;
  result: string[];
}

interface Sandbox {
  pattern: string;
  flags: string;
  input: string;
  all: boolean;
  group: number | string;
  maxMatches: number;
  maxChars: number;
}

/**
 * The only code that runs inside the vm context. It reads the globals set for each call
 * and returns a JSON string.
 */
const MATCH_SCRIPT = new vm.Script(`
(() => {
  const re = new RegExp(pattern, flags);
  let chars = 0;
  const keep = value => {
    if (value === undefined) return null;
    chars += value.length;
    return value;
  };
  const pick = m => keep(typeof group === 'string' ? m.groups[group] : m[group]);
  if (!all) {
    const m = re.exec(input);
    if (m === null) return JSON.stringify({ matched: false, result: null, groups: {} });
    const result = pick(m);
    const groups = Object.fromEntries(
      Object.entries(m.groups || {}).map(([name, value]) => [name, keep(value)]),
    );
    if (chars > maxChars) return JSON.stringify({ exceeded: 'output' });
    return JSON.stringify({ matched: true, result, groups });
  }
  const result = [];
  let matches = 0;
  for (let m = re.exec(input); m !== null; m = re.exec(input)) {
    matches += 1;
    if (matches > maxMatches) return JSON.stringify({ exceeded: 'match' });
    const value = pick(m);
    if (chars > maxChars) return JSON.stringify({ exceeded: 'output' });
    if (value !== null) result.push(value);
    if (m[0] === '') {
      // With the u flag, step over a whole code point; otherwise one code unit.
      const wide = flags.includes('u') && input.codePointAt(re.lastIndex) > 0xffff;
      re.lastIndex += wide ? 2 : 1;
    }
  }
  return JSON.stringify({ count: result.length, result });
})()
`);

const sandbox: Sandbox = {
  pattern: '',
  flags: '',
  input: '',
  all: false,
  group: 0,
  maxMatches: REGEX_MAX_MATCHES,
  maxChars: REGEX_MAX_OUTPUT_CHARS,
};
const context = vm.createContext(sandbox);

function configError(message: string): CogniPipeError {
  return new CogniPipeError(message, { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID });
}

function executionError(message: string): CogniPipeError {
  return new CogniPipeError(message, { code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED });
}

/**
 * Checks the pattern's syntax and lists its capture groups. The added empty first
 * alternative always matches `''` at once, so the author's pattern is compiled but never
 * executed outside the time limit.
 */
function inspectPattern(pattern: string, flags: string): { count: number; names: string[] } {
  try {
    new RegExp(pattern, flags);
    // The empty alternative guarantees a match, so exec() cannot return null here.
    const probe = new RegExp(`|${pattern}`, flags.replace('g', '')).exec('') as RegExpExecArray;
    return { count: probe.length - 1, names: Object.keys(probe.groups ?? {}) };
  } catch (err) {
    const reason = String(err);
    // V8's message repeats the pattern before the reason; keep only the reason.
    throw configError(`Invalid regular expression: ${reason.slice(reason.lastIndexOf(': ') + 2)}.`);
  }
}

function runMatch(timeoutMs: number): unknown {
  try {
    const json: unknown = MATCH_SCRIPT.runInContext(context, { timeout: timeoutMs });
    return JSON.parse(String(json));
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      throw executionError(`regular expression exceeded ${timeoutMs} ms — simplify the pattern`);
    }
    throw executionError('regular expression could not be run on this input.');
  } finally {
    // Do not keep up to 1 MB of input alive between calls.
    sandbox.input = '';
  }
}

/**
 * Extracts matches of a regular expression from `input` under hard limits.
 *
 * @param input - Text to search, at most 1 MB. Untrusted.
 * @param options - See {@link RegexOptions}.
 * @returns `{ count, result }` when `mode` is `all`, otherwise
 *   `{ matched, result, groups }`. All values are plain main-realm values.
 * @throws {CogniPipeError} `NODE_CONFIG_INVALID` for a bad pattern, flags, `timeoutMs` or
 *   group name; `STEP_EXECUTION_FAILED` for an oversized input, a group index the pattern
 *   does not have, an exceeded match or output limit, or a match over the time limit.
 */
export function extractRegex(
  input: string,
  options: RegexOptions,
): RegexFirstResult | RegexAllResult {
  const { pattern, flags = '', mode = 'first', group = 0 } = options;
  const timeoutMs = options.timeoutMs ?? REGEX_DEFAULT_TIMEOUT_MS;

  if (pattern.length > REGEX_MAX_PATTERN_LENGTH) {
    throw configError(`pattern must be at most ${REGEX_MAX_PATTERN_LENGTH} characters.`);
  }
  if ([...flags].some((flag, i) => !'gimsu'.includes(flag) || flags.indexOf(flag) !== i)) {
    throw configError('flags may only contain g, i, m, s and u, each at most once.');
  }
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < REGEX_MIN_TIMEOUT_MS ||
    timeoutMs > REGEX_MAX_TIMEOUT_MS
  ) {
    throw configError(
      `timeoutMs must be an integer from ${REGEX_MIN_TIMEOUT_MS} to ${REGEX_MAX_TIMEOUT_MS}.`,
    );
  }
  const { count, names } = inspectPattern(pattern, flags);
  if (typeof group === 'string' && !names.includes(group)) {
    throw configError(`Unknown capture group name "${group.slice(0, 80)}".`);
  }
  if (typeof group === 'number' && (!Number.isInteger(group) || group < 0 || group > count)) {
    throw executionError(
      `Capture group ${group} does not exist: the pattern has ${count} capture group(s).`,
    );
  }
  if (Buffer.byteLength(input, 'utf8') > REGEX_MAX_INPUT_BYTES) {
    throw executionError(`regexExtract input exceeds the 1 MB limit.`);
  }

  sandbox.pattern = pattern;
  sandbox.flags = mode === 'all' && !flags.includes('g') ? `${flags}g` : flags;
  sandbox.input = input;
  sandbox.all = mode === 'all';
  sandbox.group = group;

  const output = runMatch(timeoutMs) as (RegexFirstResult | RegexAllResult) & {
    exceeded?: 'match' | 'output';
  };
  if (output.exceeded !== undefined) {
    const limit = output.exceeded === 'match' ? REGEX_MAX_MATCHES : REGEX_MAX_OUTPUT_CHARS;
    throw executionError(`regular expression ${output.exceeded} limit of ${limit} exceeded.`);
  }
  return output;
}
