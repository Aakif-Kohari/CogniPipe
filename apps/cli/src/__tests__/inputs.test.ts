/**
 * @module inputs.test
 *
 * Covers the CLI coercion helpers: flag splitting, per-type coercion, precedence,
 * undeclared keys and the all-problems-at-once error.
 */

import { describe, expect, it } from '@jest/globals';
import { COGNIPIPE_ERROR_CODES, isCogniPipeError } from '@cognipipe/core';
import type { CogniPipeError } from '@cognipipe/core';
import type { WorkflowInputConfig } from '@cognipipe/types';
import { coerceInputValue, resolveCliInputs, splitInputFlag } from '../inputs.ts';

const declared: Record<string, WorkflowInputConfig> = {
  n: { type: 'number' },
  b: { type: 'boolean' },
  s: { type: 'string' },
};

describe('splitInputFlag', () => {
  it('splits on the first = only and allows an empty value', () => {
    expect(splitInputFlag('q=a=b')).toEqual({ key: 'q', value: 'a=b' });
    expect(splitInputFlag('q=')).toEqual({ key: 'q', value: '' });
  });

  it.each(['noequals', '=value', ''])('rejects %j', flag => {
    expect(splitInputFlag(flag)).toBeUndefined();
  });
});

describe('coerceInputValue', () => {
  it.each([
    ['42', 42],
    ['-3.5', -3.5],
    ['1e3', 1000],
    ['.5', 0.5],
    ['0', 0],
    [7, 7],
  ])('reads %j as a number', (raw, expected) => {
    expect(coerceInputValue(raw, 'number')).toBe(expected);
  });

  it.each(['', ' ', 'abc', 'NaN', 'Infinity', '0x10', ' 42', '1e999', Infinity, true, null])(
    'rejects %p as a number',
    raw => {
      expect(coerceInputValue(raw, 'number')).toBeUndefined();
    },
  );

  it.each([
    ['true', true],
    ['false', false],
    [false, false],
  ])('reads %j as a boolean', (raw, expected) => {
    expect(coerceInputValue(raw, 'boolean')).toBe(expected);
  });

  it.each(['yes', 'TRUE', '1', 1, null])('rejects %p as a boolean', raw => {
    expect(coerceInputValue(raw, 'boolean')).toBeUndefined();
  });

  it('keeps strings as they are and rejects other types', () => {
    expect(coerceInputValue('', 'string')).toBe('');
    expect(coerceInputValue(5, 'string')).toBeUndefined();
  });
});

describe('resolveCliInputs', () => {
  it('lets flags override file values and later flags override earlier ones', () => {
    const file = { n: 9, b: false, s: 'from-file' };

    expect(resolveCliInputs(declared, ['n=2', 'n=3'], file)).toEqual({
      n: 3,
      b: false,
      s: 'from-file',
    });
  });

  it('does not add defaults, which the engine applies', () => {
    expect(resolveCliInputs({ n: { type: 'number', default: 5 } }, [], {})).toEqual({});
  });

  it.each(['constructor=x', '__proto__=x', 'typo=x'])('rejects the undeclared %j', flag => {
    expect(() => resolveCliInputs(declared, [flag], {})).toThrow('is not declared');
  });

  it('says "(none)" when the workflow declares no inputs', () => {
    expect(() => resolveCliInputs({}, ['a=1'], {})).toThrow('Declared inputs: (none)');
  });

  it('reports every problem in one WORKFLOW_INPUT_INVALID error', () => {
    expect.assertions(4);
    try {
      resolveCliInputs(declared, ['ghp_pasted', 'n=abc', 'b=yes'], {});
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      const error = err as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_INPUT_INVALID);
      expect(error.message).not.toContain('ghp_pasted');
      expect(error.context).toEqual({
        problems: ['--input', 'n', 'b'].map(name => ({ name, reason: expect.any(String) })),
      });
    }
  });
});
