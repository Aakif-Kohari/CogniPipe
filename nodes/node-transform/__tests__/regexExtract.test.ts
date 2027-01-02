/**
 * @module regexExtract.test
 *
 * Regex extraction: modes, groups, flags, validation, the ReDoS time limit, empty-match
 * termination and output limits. Everything is in-memory.
 */

import { performance } from 'node:perf_hooks';
import vm from 'node:vm';
import { TransformNode } from '../src/index';
import { extractRegex } from '../src/regex';
import { COGNIPIPE_ERROR_CODES } from '@cognipipe/core';
import type { IExecutionContext } from '@cognipipe/types';

function contextWith(body: unknown): IExecutionContext {
  const ctx: IExecutionContext = {
    get: key => (key === 'body' ? body : undefined),
    set: () => ctx,
    has: key => key === 'body',
    interpolate: template => template,
    toJSON: () => ({ body }),
  };
  return ctx;
}

const node = new TransformNode();
const { NODE_CONFIG_INVALID, STEP_EXECUTION_FAILED } = COGNIPIPE_ERROR_CODES;

function run(config: Record<string, unknown>, body?: unknown) {
  return node.execute({ operation: 'regexExtract', ...config }, contextWith(body));
}

const version = { pattern: '(?<major>\\d+)\\.(?<minor>\\d+)', input: 'v1.23' };

describe('first mode', () => {
  it('matches without groups', async () => {
    await expect(run({ pattern: '\\d+', input: 'abc 123 456' })).resolves.toEqual({
      operation: 'regexExtract',
      matched: true,
      result: '123',
      groups: {},
    });
  });

  it('returns the full match and fills named groups', async () => {
    await expect(run(version)).resolves.toEqual({
      operation: 'regexExtract',
      matched: true,
      result: '1.23',
      groups: { major: '1', minor: '23' },
    });
  });

  it.each<[number | string, string]>([
    [0, '1.23'],
    [1, '1'],
    ['minor', '23'],
  ])('selects group %s', async (group, expected) => {
    await expect(run({ ...version, group })).resolves.toMatchObject({ result: expected });
  });

  it('reports no match', async () => {
    await expect(run({ pattern: '(?<n>\\d)', input: 'none' })).resolves.toEqual({
      operation: 'regexExtract',
      matched: false,
      result: null,
      groups: {},
    });
  });

  it('returns null for groups that did not take part', async () => {
    await expect(run({ pattern: '(?<a>a)|(?<b>b)', input: 'b', group: 'a' })).resolves.toEqual({
      operation: 'regexExtract',
      matched: true,
      result: null,
      groups: { a: null, b: 'b' },
    });
  });

  it.each<[string, string, string, string]>([
    ['i', 'hello', 'HELLO', 'HELLO'],
    ['m', '^b$', 'a\nb', 'b'],
    ['s', 'a.b', 'a\nb', 'a\nb'],
    ['u', '^.$', '\u{1F600}', '\u{1F600}'],
    ['g', '\\d', 'a12', '1'],
  ])('applies the %s flag', async (flags, pattern, input, expected) => {
    await expect(run({ pattern, flags, input })).resolves.toMatchObject({ result: expected });
  });
});

describe('all mode', () => {
  it('collects every match', async () => {
    await expect(run({ pattern: '\\d+', mode: 'all', input: 'a1 b22 c333' })).resolves.toEqual({
      operation: 'regexExtract',
      count: 3,
      result: ['1', '22', '333'],
    });
  });

  it.each<[number | string]>([[1], ['n']])('collects group %s', async group => {
    await expect(
      run({ pattern: '(?<n>\\d)x', mode: 'all', group, input: '1x2x' }),
    ).resolves.toMatchObject({ count: 2, result: ['1', '2'] });
  });

  it('skips matches where the group did not take part', async () => {
    await expect(
      run({ pattern: '(a)|b', mode: 'all', group: 1, input: 'abab' }),
    ).resolves.toMatchObject({ count: 2, result: ['a', 'a'] });
  });

  it.each<[string, string, string, string[]]>([
    ['a*', '', 'aaa', ['aaa', '']],
    ['', '', 'ab', ['', '', '']],
    ['', '', '\u{1F600}', ['', '', '']],
    ['', 'u', '\u{1F600}', ['', '']],
  ])('terminates on empty matches: /%s/%s on %j', async (pattern, flags, input, result) => {
    await expect(run({ pattern, flags, mode: 'all', input })).resolves.toMatchObject({ result });
  });
});

describe('input and output', () => {
  it('reads a string via inputPath', async () => {
    await expect(run({ pattern: '\\d', inputPath: 'body' }, 'a7')).resolves.toMatchObject({
      result: '7',
    });
  });

  it('rejects a non-string value', async () => {
    await expect(run({ pattern: '\\d', inputPath: 'body' }, 42)).rejects.toMatchObject({
      code: STEP_EXECUTION_FAILED,
    });
  });

  it('returns plain main-realm values', () => {
    const all = extractRegex('a1b2', { pattern: '\\d', mode: 'all' });
    expect(Array.isArray(all.result)).toBe(true);
    expect(Object.getPrototypeOf(all.result)).toBe(Array.prototype);
    const first = extractRegex('v1.23', { pattern: version.pattern });
    expect(Object.getPrototypeOf(first)).toBe(Object.prototype);
  });
});

describe('validation', () => {
  it.each<[string, Record<string, unknown>]>([
    ['a pattern over 500 characters', { pattern: 'x'.repeat(501) }],
    ['an unknown flag', { flags: 'y' }],
    ['a duplicate flag', { flags: 'gg' }],
    ['timeoutMs 9', { timeoutMs: 9 }],
    ['timeoutMs 1001', { timeoutMs: 1001 }],
    ['an unknown group name', { group: 'nope' }],
  ])('rejects %s as config', async (_label, extra) => {
    await expect(run({ pattern: 'a', input: 'a', ...extra })).rejects.toMatchObject({
      code: NODE_CONFIG_INVALID,
    });
  });

  it('includes the engine reason for bad syntax', async () => {
    await expect(run({ pattern: '(', input: 'x' })).rejects.toMatchObject({
      code: NODE_CONFIG_INVALID,
      message: 'Invalid regular expression: Unterminated group.',
    });
  });

  it.each<[string, Parameters<typeof extractRegex>[1]]>([
    ['a long pattern', { pattern: 'x'.repeat(501) }],
    ['a bad flag', { pattern: 'a', flags: 'y' }],
    ['a fractional timeout', { pattern: 'a', timeoutMs: 10.5 }],
  ])('also rejects %s from direct callers', (_label, options) => {
    expect(() => extractRegex('a', options)).toThrow(
      expect.objectContaining({ code: NODE_CONFIG_INVALID }),
    );
  });

  it.each([10, 1000])('accepts timeoutMs %s', async timeoutMs => {
    await expect(run({ pattern: 'a', input: 'a', timeoutMs })).resolves.toMatchObject({
      matched: true,
    });
  });

  it('rejects a group index the pattern does not have', async () => {
    await expect(run({ ...version, group: 3 })).rejects.toMatchObject({
      code: STEP_EXECUTION_FAILED,
    });
  });

  it.each([
    ['ASCII', 'a'.repeat(1_048_577)],
    ['multi-byte', '€'.repeat(349_526)],
  ])('rejects %s input over 1 MB', async (_label, input) => {
    await expect(run({ pattern: 'a', input })).rejects.toMatchObject({
      code: STEP_EXECUTION_FAILED,
    });
  });
});

describe('limits', () => {
  it('aborts catastrophic backtracking within the time limit', async () => {
    const start = performance.now();
    await expect(run({ pattern: '(a+)+$', input: `${'a'.repeat(40)}b` })).rejects.toMatchObject({
      code: STEP_EXECUTION_FAILED,
      message: 'regular expression exceeded 100 ms — simplify the pattern',
    });
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('still works after a timeout', async () => {
    await expect(run({ pattern: '\\d+', input: 'abc 99' })).resolves.toMatchObject({
      result: '99',
    });
  });

  it('reports any other failure inside the vm without leaking its message', async () => {
    const spy = jest.spyOn(vm.Script.prototype, 'runInContext').mockImplementationOnce(() => {
      throw new RangeError('internal detail');
    });
    try {
      await expect(run({ pattern: 'a', input: 'a' })).rejects.toMatchObject({
        code: STEP_EXECUTION_FAILED,
        message: 'regular expression could not be run on this input.',
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('caps all mode at 10000 matches', async () => {
    const ok = await run({ pattern: 'a', mode: 'all', input: 'a'.repeat(10_000) });
    expect(ok).toMatchObject({ count: 10_000 });
    await expect(
      run({ pattern: 'a', mode: 'all', input: 'a'.repeat(10_001) }),
    ).rejects.toMatchObject({ message: 'regular expression match limit of 10000 exceeded.' });
  });

  it.each([
    ['all', '(?=(a*))'],
    ['first', '(?=(?<a>a*))(?=(?<b>a*))(?=(?<c>a*))(?=(?<d>a*))(?=(?<e>a*))'],
  ])('caps the returned text in %s mode', async (mode, pattern) => {
    const input = 'a'.repeat(1_000_000);
    const group = mode === 'all' ? 1 : 0;
    await expect(run({ pattern, mode, group, input, timeoutMs: 1000 })).rejects.toMatchObject({
      message: 'regular expression output limit of 4194304 exceeded.',
    });
  });
});
