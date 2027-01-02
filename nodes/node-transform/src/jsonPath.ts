/**
 * @module jsonPath
 *
 * In-house JSONPath engine for TransformNode's `jsonPath` operation: a documented subset
 * of RFC 9535, built as three pure stages.
 *
 * 1. `tokenize`        — path text to tokens (character by character, no regex).
 * 2. `parseJsonPath`   — recursive-descent parser, tokens to segments.
 * 3. `evaluateJsonPath` — segments plus a document to the matched values.
 *
 * No `eval` and no `new Function`. Members and array elements are read only when
 * `Object.hasOwn` says they are the value's own, and a `__proto__` key is never traversed at
 * all. As in JSON, a hole or an `undefined` value counts as absent. The number of nodes a
 * segment may produce and the depth of recursive descent are both bounded.
 */

import { CogniPipeError, COGNIPIPE_ERROR_CODES } from '@cognipipe/core';

/** Maximum accepted length of a JSONPath, in characters. */
export const JSONPATH_MAX_PATH_LENGTH = 1000;
/** Maximum nodes any one segment (including one inside a filter) may produce. */
export const JSONPATH_MAX_RESULTS = 10_000;
/** Maximum nesting depth recursive descent and structural comparison will follow. */
export const JSONPATH_MAX_DEPTH = 64;

const SUPPORTED_SYNTAX =
  `Supported: $, .name, ['name'] / ["name"], .* / [*], [n], [start:end:step], unions such as ` +
  `[0,2], ..name / ..* / ..[...], and filters [?expr] using @ paths, literals, ` +
  `== != < <= > >=, && || ! and parentheses. Function extensions and $ inside filters are not supported.`;

/** One selector inside a segment. */
export type JsonPathSelector =
  | { readonly kind: 'name'; readonly name: string }
  | { readonly kind: 'wildcard' }
  | { readonly kind: 'index'; readonly index: number }
  | {
      readonly kind: 'slice';
      readonly start?: number;
      readonly end?: number;
      readonly step: number;
    }
  | { readonly kind: 'filter'; readonly expression: JsonPathExpression };

/** A child segment, or a recursive-descent segment when `descendant` is true. */
export interface JsonPathSegment {
  readonly descendant: boolean;
  readonly selectors: readonly JsonPathSelector[];
}

/** Comparison operators allowed in a filter. */
export type JsonPathOperator = '==' | '!=' | '<' | '<=' | '>' | '>=';

/** One side of a comparison: a literal, or a query that can match at most one node. */
export type JsonPathOperand =
  | { readonly kind: 'literal'; readonly value: string | number | boolean | null }
  | { readonly kind: 'query'; readonly segments: readonly JsonPathSegment[] };

/** Parsed filter expression. */
export type JsonPathExpression =
  | {
      readonly kind: 'or' | 'and';
      readonly left: JsonPathExpression;
      readonly right: JsonPathExpression;
    }
  | { readonly kind: 'not'; readonly operand: JsonPathExpression }
  | { readonly kind: 'exists'; readonly segments: readonly JsonPathSegment[] }
  | {
      readonly kind: 'compare';
      readonly operator: JsonPathOperator;
      readonly left: JsonPathOperand;
      readonly right: JsonPathOperand;
    };

interface Token {
  readonly type: 'punct' | 'name' | 'string' | 'number' | 'end';
  /** Punctuation or name text, the decoded string, or the number exactly as written. */
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

const TWO_CHAR_PUNCT = ['..', '&&', '||', '==', '!=', '<=', '>='];
const ONE_CHAR_PUNCT = '$@.[](),:*?!<>';
const WHITESPACE = ' \t\r\n';
const HEX_DIGITS = '0123456789abcdef';
const SIMPLE_ESCAPES = new Map([
  ["'", "'"],
  ['"', '"'],
  ['\\', '\\'],
  ['/', '/'],
  ['b', '\b'],
  ['f', '\f'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
]);

function syntaxError(position: number, detail: string): CogniPipeError {
  return new CogniPipeError(
    `Invalid JSONPath at position ${position}: ${detail}. ${SUPPORTED_SYNTAX}`,
    { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID, context: { position } },
  );
}

function limitError(name: string, limit: number): CogniPipeError {
  return new CogniPipeError(
    `JSONPath ${name} limit of ${limit} exceeded. Narrow the path or query a smaller part of the document.`,
    { code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED, context: { limit } },
  );
}

function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

function isNameStart(char: string): boolean {
  return (
    (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || char === '_' || char >= '\u0080'
  );
}

/** Reads the quoted string that opens at `start`, decoding its escapes. */
function readString(path: string, start: number): Token {
  const quote = path.charAt(start);
  let value = '';
  let pos = start + 1;
  while (pos < path.length) {
    const char = path.charAt(pos);
    if (char === quote) {
      return { type: 'string', text: value, start, end: pos + 1 };
    }
    if (char < ' ') {
      throw syntaxError(pos, 'control characters in a string must be escaped');
    }
    if (char !== '\\') {
      value += char;
      pos += 1;
      continue;
    }
    const escape = path.charAt(pos + 1);
    if (escape === 'u') {
      let code = 0;
      for (let offset = 2; offset < 6; offset += 1) {
        const hex = path.charAt(pos + offset).toLowerCase();
        const digit = hex === '' ? -1 : HEX_DIGITS.indexOf(hex);
        if (digit === -1) {
          throw syntaxError(pos, 'a \\u escape needs four hex digits');
        }
        code = code * 16 + digit;
      }
      value += String.fromCharCode(code);
      pos += 6;
      continue;
    }
    const decoded = SIMPLE_ESCAPES.get(escape);
    if (decoded === undefined) {
      throw syntaxError(pos, 'invalid escape in string');
    }
    value += decoded;
    pos += 2;
  }
  throw syntaxError(start, 'unterminated string');
}

/** Reads `-?digits(.digits)?([eE][+-]?digits)?` starting at `start`. */
function readNumber(path: string, start: number): Token {
  let pos = start;
  const digits = (): void => {
    const first = pos;
    while (isDigit(path.charAt(pos))) {
      pos += 1;
    }
    if (pos === first) {
      throw syntaxError(start, 'malformed number');
    }
  };
  if (path.charAt(pos) === '-') {
    pos += 1;
  }
  const integerStart = pos;
  digits();
  if (pos - integerStart > 1 && path.charAt(integerStart) === '0') {
    throw syntaxError(start, 'leading zeros are not allowed');
  }
  if (path.charAt(pos) === '.') {
    pos += 1;
    digits();
  }
  if (path.charAt(pos) === 'e' || path.charAt(pos) === 'E') {
    pos += 1;
    if (path.charAt(pos) === '+' || path.charAt(pos) === '-') {
      pos += 1;
    }
    digits();
  }
  return { type: 'number', text: path.slice(start, pos), start, end: pos };
}

/** Splits a path into tokens. Blank space separates tokens and is otherwise dropped. */
function tokenize(path: string): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  while (pos < path.length) {
    const char = path.charAt(pos);
    if (WHITESPACE.includes(char)) {
      pos += 1;
      continue;
    }
    let token: Token;
    const pair = path.slice(pos, pos + 2);
    if (TWO_CHAR_PUNCT.includes(pair)) {
      token = { type: 'punct', text: pair, start: pos, end: pos + 2 };
    } else if (ONE_CHAR_PUNCT.includes(char)) {
      token = { type: 'punct', text: char, start: pos, end: pos + 1 };
    } else if (char === "'" || char === '"') {
      token = readString(path, pos);
    } else if (char === '-' || isDigit(char)) {
      token = readNumber(path, pos);
    } else if (isNameStart(char)) {
      let end = pos + 1;
      while (isNameStart(path.charAt(end)) || isDigit(path.charAt(end))) {
        end += 1;
      }
      token = { type: 'name', text: path.slice(pos, end), start: pos, end };
    } else {
      throw syntaxError(pos, 'unexpected character');
    }
    tokens.push(token);
    pos = token.end;
  }
  return tokens;
}

/** Recursive-descent parser over one token list. */
class Parser {
  readonly #tokens: readonly Token[];
  readonly #endToken: Token;
  #next = 0;

  constructor(tokens: readonly Token[], length: number) {
    this.#tokens = tokens;
    this.#endToken = { type: 'end', text: '', start: length, end: length };
  }

  parsePath(): JsonPathSegment[] {
    const root = this.#take();
    if (root.text !== '$' || root.type !== 'punct' || root.start !== 0) {
      throw syntaxError(0, "a JSONPath must start with '$'");
    }
    const segments = this.#segments();
    const rest = this.#peek();
    if (rest.type !== 'end') {
      throw syntaxError(
        rest.start,
        rest.text === '('
          ? 'function extensions are not supported'
          : 'unexpected text after the path',
      );
    }
    const last = this.#tokens[this.#tokens.length - 1];
    if (last !== undefined && last.end !== this.#endToken.end) {
      throw syntaxError(last.end, 'trailing blank space after the path');
    }
    return segments;
  }

  #peek(): Token {
    return this.#tokens[this.#next] ?? this.#endToken;
  }

  #take(): Token {
    const token = this.#peek();
    this.#next += 1;
    return token;
  }

  #is(punct: string): boolean {
    const token = this.#peek();
    return token.type === 'punct' && token.text === punct;
  }

  #accept(punct: string): boolean {
    if (!this.#is(punct)) {
      return false;
    }
    this.#next += 1;
    return true;
  }

  #expect(punct: string): void {
    if (!this.#accept(punct)) {
      throw syntaxError(this.#peek().start, `expected '${punct}'`);
    }
  }

  #segments(): JsonPathSegment[] {
    const segments: JsonPathSegment[] = [];
    for (;;) {
      if (this.#is('.')) {
        const dot = this.#take();
        segments.push({ descendant: false, selectors: [this.#shorthand(dot)] });
      } else if (this.#is('..')) {
        const dots = this.#take();
        const adjacentBracket = this.#is('[') && this.#peek().start === dots.end;
        const selectors = adjacentBracket ? this.#bracket() : [this.#shorthand(dots)];
        segments.push({ descendant: true, selectors });
      } else if (this.#is('[')) {
        segments.push({ descendant: false, selectors: this.#bracket() });
      } else {
        return segments;
      }
    }
  }

  /** A name or `*` written directly after `.` or `..`. */
  #shorthand(dots: Token): JsonPathSelector {
    const token = this.#take();
    if (token.start === dots.end) {
      if (token.type === 'name') {
        return { kind: 'name', name: token.text };
      }
      if (token.type === 'punct' && token.text === '*') {
        return { kind: 'wildcard' };
      }
    }
    throw syntaxError(dots.end, `expected a member name or '*' after '${dots.text}'`);
  }

  #bracket(): JsonPathSelector[] {
    this.#expect('[');
    const selectors = [this.#selector()];
    while (this.#accept(',')) {
      selectors.push(this.#selector());
    }
    this.#expect(']');
    return selectors;
  }

  #selector(): JsonPathSelector {
    if (this.#accept('*')) {
      return { kind: 'wildcard' };
    }
    if (this.#accept('?')) {
      return { kind: 'filter', expression: this.#or() };
    }
    if (this.#peek().type === 'string') {
      return { kind: 'name', name: this.#take().text };
    }
    const start = this.#integer();
    if (!this.#accept(':')) {
      if (start === undefined) {
        throw syntaxError(this.#peek().start, 'expected a name, index, slice, * or filter');
      }
      return { kind: 'index', index: start };
    }
    const end = this.#integer();
    const step = this.#accept(':') ? this.#integer() : undefined;
    return { kind: 'slice', start, end, step: step ?? 1 };
  }

  /** An optional integer; `undefined` when the next token is not a number. */
  #integer(): number | undefined {
    if (this.#peek().type !== 'number') {
      return undefined;
    }
    const token = this.#take();
    const value = Number(token.text);
    const isInteger = [...token.text].every(char => char === '-' || isDigit(char));
    if (!isInteger || token.text === '-0' || !Number.isSafeInteger(value)) {
      throw syntaxError(token.start, 'index and slice values must be safe integers (not -0)');
    }
    return value;
  }

  #or(): JsonPathExpression {
    let left = this.#and();
    while (this.#accept('||')) {
      left = { kind: 'or', left, right: this.#and() };
    }
    return left;
  }

  #and(): JsonPathExpression {
    let left = this.#basic();
    while (this.#accept('&&')) {
      left = { kind: 'and', left, right: this.#basic() };
    }
    return left;
  }

  #basic(): JsonPathExpression {
    if (this.#accept('!')) {
      if (this.#is('(')) {
        return { kind: 'not', operand: this.#parenthesized() };
      }
      this.#expect('@');
      return { kind: 'not', operand: { kind: 'exists', segments: this.#segments() } };
    }
    if (this.#is('(')) {
      return this.#parenthesized();
    }
    const leftStart = this.#peek().start;
    const left = this.#operand();
    const operator = this.#operator();
    if (operator === undefined) {
      if (left.kind === 'literal') {
        throw syntaxError(leftStart, 'a literal must be part of a comparison');
      }
      return { kind: 'exists', segments: left.segments };
    }
    this.#assertSingular(left, leftStart);
    const rightStart = this.#peek().start;
    const right = this.#operand();
    this.#assertSingular(right, rightStart);
    return { kind: 'compare', operator, left, right };
  }

  #parenthesized(): JsonPathExpression {
    this.#expect('(');
    const expression = this.#or();
    this.#expect(')');
    return expression;
  }

  #operator(): JsonPathOperator | undefined {
    for (const operator of ['==', '!=', '<=', '>=', '<', '>'] as const) {
      if (this.#accept(operator)) {
        return operator;
      }
    }
    return undefined;
  }

  #operand(): JsonPathOperand {
    const token = this.#take();
    if (token.type === 'string') {
      return { kind: 'literal', value: token.text };
    }
    if (token.type === 'number') {
      return { kind: 'literal', value: Number(token.text) };
    }
    if (token.type === 'name') {
      if (this.#is('(')) {
        throw syntaxError(token.start, 'function extensions are not supported');
      }
      if (token.text === 'true' || token.text === 'false') {
        return { kind: 'literal', value: token.text === 'true' };
      }
      if (token.text === 'null') {
        return { kind: 'literal', value: null };
      }
    }
    if (token.text === '@' && token.type === 'punct') {
      return { kind: 'query', segments: this.#segments() };
    }
    if (token.text === '$' && token.type === 'punct') {
      throw syntaxError(token.start, '$ sub-queries inside filters are not supported');
    }
    throw syntaxError(token.start, 'expected an @ path or a literal');
  }

  #assertSingular(operand: JsonPathOperand, position: number): void {
    if (operand.kind !== 'query') {
      return;
    }
    const singular = operand.segments.every(
      ({ descendant, selectors }) =>
        !descendant &&
        selectors.length === 1 &&
        (selectors[0]?.kind === 'name' || selectors[0]?.kind === 'index'),
    );
    if (!singular) {
      throw syntaxError(position, 'only .name and [n] steps can be compared');
    }
  }
}

/**
 * Parses a JSONPath into segments.
 *
 * @param path - Path text starting with `$`, at most 1000 characters.
 * @returns The segments (empty for `$` alone).
 * @throws {CogniPipeError} `NODE_CONFIG_INVALID`, naming the problem position and the
 *   supported syntax.
 */
export function parseJsonPath(path: string): JsonPathSegment[] {
  if (path.length > JSONPATH_MAX_PATH_LENGTH) {
    throw syntaxError(
      JSONPATH_MAX_PATH_LENGTH,
      `the path is longer than ${JSONPATH_MAX_PATH_LENGTH} characters`,
    );
  }
  return new Parser(tokenize(path), path.length).parsePath();
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True for `{}` literals and `Object.create(null)` objects, from any realm. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isObject(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** The value's own element or member, or `undefined` for a hole or anything inherited. */
function ownValue(container: object, key: string | number): unknown {
  return Object.hasOwn(container, key)
    ? (container as Record<string | number, unknown>)[key]
    : undefined;
}

/** Own keys that may be traversed, in insertion order (index order for an array). */
function memberKeys(value: object): string[] {
  return Object.keys(value).filter(
    key => key !== '__proto__' && ownValue(value, key) !== undefined,
  );
}

/** Array elements or object member values; nothing for scalars. */
function childrenOf(node: unknown): readonly unknown[] {
  if (Array.isArray(node)) {
    // Only index keys: an array can also carry named properties.
    return memberKeys(node)
      .filter(key => String(Number(key) >>> 0) === key)
      .map(key => ownValue(node, key));
  }
  return isObject(node) ? memberKeys(node).map(key => node[key]) : [];
}

function push(out: unknown[], value: unknown): void {
  if (out.length >= JSONPATH_MAX_RESULTS) {
    throw limitError('result count', JSONPATH_MAX_RESULTS);
  }
  out.push(value);
}

/** Adds the value's own element or member, if it has one. */
function pushOwn(out: unknown[], container: object, key: string | number): void {
  const value = ownValue(container, key);
  if (value !== undefined) {
    push(out, value);
  }
}

/** RFC 9535 §2.3.4: array slicing, including negative steps. A step of 0 selects nothing. */
function selectSlice(
  array: readonly unknown[],
  slice: Extract<JsonPathSelector, { kind: 'slice' }>,
  out: unknown[],
): void {
  const { step } = slice;
  const length = array.length;
  const normalize = (index: number): number => (index >= 0 ? index : length + index);
  const clamp = (index: number, low: number, high: number): number =>
    Math.min(Math.max(index, low), high);
  if (step > 0) {
    const lower = clamp(normalize(slice.start ?? 0), 0, length);
    const upper = clamp(normalize(slice.end ?? length), 0, length);
    for (let i = lower; i < upper; i += step) {
      pushOwn(out, array, i);
    }
  } else if (step < 0) {
    const upper = clamp(normalize(slice.start ?? length - 1), -1, length - 1);
    const lower = clamp(normalize(slice.end ?? -length - 1), -1, length - 1);
    for (let i = upper; i > lower; i += step) {
      pushOwn(out, array, i);
    }
  }
}

function select(node: unknown, selector: JsonPathSelector, out: unknown[]): void {
  switch (selector.kind) {
    case 'name':
      if (isObject(node) && selector.name !== '__proto__') {
        pushOwn(out, node, selector.name);
      }
      return;
    case 'index':
      if (Array.isArray(node)) {
        const index = selector.index < 0 ? node.length + selector.index : selector.index;
        if (index >= 0 && index < node.length) {
          pushOwn(out, node, index);
        }
      }
      return;
    case 'slice':
      if (Array.isArray(node)) {
        selectSlice(node, selector, out);
      }
      return;
    case 'wildcard':
      for (const child of childrenOf(node)) {
        push(out, child);
      }
      return;
    case 'filter':
      for (const child of childrenOf(node)) {
        if (test(selector.expression, child)) {
          push(out, child);
        }
      }
  }
}

/** Applies the selectors to `node` and then to every descendant, in document order. */
function descend(
  node: unknown,
  selectors: readonly JsonPathSelector[],
  out: unknown[],
  depth: number,
): void {
  if (depth > JSONPATH_MAX_DEPTH) {
    throw limitError('recursion depth', JSONPATH_MAX_DEPTH);
  }
  for (const selector of selectors) {
    select(node, selector, out);
  }
  for (const child of childrenOf(node)) {
    descend(child, selectors, out, depth + 1);
  }
}

/** RFC 9535 equality. `undefined` stands for "Nothing": the query matched no node. */
function equals(left: unknown, right: unknown, depth: number): boolean {
  if (depth > JSONPATH_MAX_DEPTH) {
    throw limitError('recursion depth', JSONPATH_MAX_DEPTH);
  }
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) {
      return false;
    }
    // Not every(): it skips holes on one side only, so the order of operands would matter.
    for (let i = 0; i < left.length; i += 1) {
      if (!equals(ownValue(left, i), ownValue(right, i), depth + 1)) {
        return false;
      }
    }
    return true;
  }
  // Other objects, such as a Date, have no members to compare: only the same one is equal.
  if (isPlainObject(left) && isPlainObject(right)) {
    const keys = memberKeys(left);
    return (
      keys.length === memberKeys(right).length &&
      keys.every(key => equals(left[key], ownValue(right, key), depth + 1))
    );
  }
  return false;
}

/** `<` is defined for two numbers or two strings (by code point); otherwise false. */
function lessThan(left: unknown, right: unknown): boolean {
  if (typeof left === 'number' && typeof right === 'number') {
    return left < right;
  }
  if (typeof left !== 'string' || typeof right !== 'string') {
    return false;
  }
  const a = [...left];
  const b = [...right];
  for (let i = 0; i < a.length && i < b.length; i += 1) {
    // Both indices are in range, so neither side is undefined.
    const difference = Number(a[i]?.codePointAt(0)) - Number(b[i]?.codePointAt(0));
    if (difference !== 0) {
      return difference < 0;
    }
  }
  return a.length < b.length;
}

function compare(operator: JsonPathOperator, left: unknown, right: unknown): boolean {
  switch (operator) {
    case '==':
      return equals(left, right, 0);
    case '!=':
      return !equals(left, right, 0);
    case '<':
      return lessThan(left, right);
    case '<=':
      return lessThan(left, right) || equals(left, right, 0);
    case '>':
      return lessThan(right, left);
    case '>=':
      return lessThan(right, left) || equals(left, right, 0);
  }
}

function operandValue(operand: JsonPathOperand, current: unknown): unknown {
  return operand.kind === 'literal'
    ? operand.value
    : evaluateJsonPath(current, operand.segments)[0];
}

function test(expression: JsonPathExpression, current: unknown): boolean {
  switch (expression.kind) {
    case 'or':
      return test(expression.left, current) || test(expression.right, current);
    case 'and':
      return test(expression.left, current) && test(expression.right, current);
    case 'not':
      return !test(expression.operand, current);
    case 'exists':
      return evaluateJsonPath(current, expression.segments).length > 0;
    case 'compare':
      return compare(
        expression.operator,
        operandValue(expression.left, current),
        operandValue(expression.right, current),
      );
  }
}

/**
 * Evaluates parsed segments against a document.
 *
 * @param document - Any JSON value.
 * @param segments - Output of {@link parseJsonPath}.
 * @returns Matched values in document order; `[]` when nothing matches.
 * @throws {CogniPipeError} `STEP_EXECUTION_FAILED` when a limit is exceeded.
 */
export function evaluateJsonPath(
  document: unknown,
  segments: readonly JsonPathSegment[],
): unknown[] {
  let nodes: unknown[] = [document];
  for (const { descendant, selectors } of segments) {
    const next: unknown[] = [];
    for (const node of nodes) {
      if (descendant) {
        descend(node, selectors, next, 0);
      } else {
        for (const selector of selectors) {
          select(node, selector, next);
        }
      }
    }
    nodes = next;
  }
  return nodes;
}

/**
 * Parses and evaluates a path in one call.
 *
 * @param document - Any JSON value.
 * @param path - JSONPath text; see the README for the supported subset.
 * @returns Matched values in document order.
 * @throws {CogniPipeError} See {@link parseJsonPath} and {@link evaluateJsonPath}.
 */
export function queryJsonPath(document: unknown, path: string): unknown[] {
  return evaluateJsonPath(document, parseJsonPath(path));
}
