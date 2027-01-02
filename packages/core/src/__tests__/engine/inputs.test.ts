/**
 * @module inputs.test
 *
 * Covers resolveWorkflowInputs(): defaults, overrides, strict types, enums, falsy values,
 * prototype-member names and the all-problems-at-once error.
 */

import type { WorkflowInputConfig } from '@cognipipe/types';
import { resolveWorkflowInputs } from '../../engine/inputs';
import { CogniPipeError, isCogniPipeError } from '../../errors/CogniPipeError';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes';

const declared: Record<string, WorkflowInputConfig> = {
  repo: { type: 'string' },
  channel: { type: 'string', enum: ['#ops', '#dev'], default: '#dev' },
  count: { type: 'number', default: 3 },
  dryRun: { type: 'boolean', default: false },
};

/** Runs the resolver on input that must be rejected and returns the error message. */
function messageFor(provided: unknown, inputs = declared): string {
  try {
    resolveWorkflowInputs(inputs, provided as Record<string, unknown>);
  } catch (err) {
    return (err as CogniPipeError).message;
  }
  return 'accepted';
}

describe('resolveWorkflowInputs', () => {
  it('applies defaults for absent optional inputs', () => {
    expect(resolveWorkflowInputs(declared, { repo: 'a/b' })).toEqual({
      repo: 'a/b',
      channel: '#dev',
      count: 3,
      dryRun: false,
    });
  });

  it('lets provided values, including enum members, override defaults', () => {
    const provided = { repo: 'a/b', channel: '#ops', count: 7, dryRun: true };

    expect(resolveWorkflowInputs(declared, provided)).toEqual(provided);
  });

  it('treats 0, false and the empty string as real values', () => {
    expect(resolveWorkflowInputs(declared, { repo: '', count: 0, dryRun: false })).toEqual({
      repo: '',
      channel: '#dev',
      count: 0,
      dryRun: false,
    });
  });

  it('treats an undefined value as absent', () => {
    expect(resolveWorkflowInputs({ n: { type: 'number', default: 5 } }, { n: undefined })).toEqual({
      n: 5,
    });
  });

  it('omits an optional input that has no default', () => {
    expect(resolveWorkflowInputs({ note: { type: 'string', required: false } }, undefined)).toEqual(
      {},
    );
  });

  it('handles an input named constructor', () => {
    const inputs: Record<string, WorkflowInputConfig> = { constructor: { type: 'string' } };

    expect(resolveWorkflowInputs(inputs, { constructor: 'safe' })).toEqual({ constructor: 'safe' });
    expect(messageFor({}, inputs)).toContain('"constructor" is required');
    expect(messageFor({ repo: 'a/b', toString: 'x' })).toContain('"toString" is not declared');
  });

  it.each([
    [{}, '"repo" is required'],
    [{ repo: 'a/b', typo: 1 }, 'Declared inputs: "repo", "channel", "count", "dryRun"'],
    [{ repo: 'a/b', count: '42' }, 'must be a number, but received string "42"'],
    [{ repo: null }, 'must be a string, but received null'],
    [{ repo: ['a'] }, 'must be a string, but received array'],
    [{ repo: 'a/b', count: NaN }, 'must be a finite number'],
    [{ repo: 'a/b', channel: '#x' }, 'must be one of "#ops", "#dev", but received "#x"'],
  ])('rejects %j', (provided, expected) => {
    expect(messageFor(provided)).toContain(expected);
  });

  it('says "(none)" when nothing is declared', () => {
    expect(messageFor({ a: 1 }, {})).toContain('Declared inputs: (none)');
  });

  it.each([[null], [['a']], ['text'], [42]])('rejects %j in place of an object', provided => {
    expect(messageFor(provided)).toContain('must be an object');
  });

  it('collects every problem into one error with context.problems', () => {
    expect.assertions(4);
    try {
      resolveWorkflowInputs(declared, { channel: '#x', count: '42', typo: 1 });
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      const error = err as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_INPUT_INVALID);
      expect(error.message).toMatch(/typo.*repo.*channel.*count/);
      expect(error.context).toEqual({
        problems: ['typo', 'repo', 'channel', 'count'].map(name => ({
          name,
          reason: expect.stringContaining(name),
        })),
      });
    }
  });

  it('masks URL credentials in a rejected value', () => {
    const message = messageFor({ repo: 'a/b', count: 'https://user:s3cret@host' });

    expect(message).not.toContain('s3cret');
  });
});
