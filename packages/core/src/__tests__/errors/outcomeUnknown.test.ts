import { CogniPipeError } from '../../errors/CogniPipeError';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes';
import { OUTCOME_UNKNOWN_CONTEXT_KEY, isOutcomeUnknown } from '../../errors/outcomeUnknown';

describe('isOutcomeUnknown', () => {
  it('exposes the context key name as a stable constant', () => {
    expect(OUTCOME_UNKNOWN_CONTEXT_KEY).toBe('outcomeUnknown');
  });

  it('is true when context.outcomeUnknown is exactly true', () => {
    const err = new CogniPipeError('timed out', {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      context: { outcomeUnknown: true },
    });
    expect(isOutcomeUnknown(err)).toBe(true);
  });

  it.each([false, 'true', 1, undefined, null])('is false when the flag is %p', flag => {
    const err = new CogniPipeError('failed', {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      context: { outcomeUnknown: flag },
    });
    expect(isOutcomeUnknown(err)).toBe(false);
  });

  it('is false for an error with no context', () => {
    const err = new CogniPipeError('failed', { code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED });
    expect(isOutcomeUnknown(err)).toBe(false);
  });

  it.each([null, undefined, 'x', 42, true, { context: null }, { context: 'x' }])(
    'is false for the non-error value %p',
    value => {
      expect(isOutcomeUnknown(value)).toBe(false);
    },
  );

  it('works on a plain object carrying the flag (a cross-realm error)', () => {
    expect(isOutcomeUnknown({ context: { outcomeUnknown: true } })).toBe(true);
  });

  it('never throws on a revoked Proxy or a throwing getter', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(isOutcomeUnknown(proxy)).toBe(false);
    expect(
      isOutcomeUnknown({
        get context(): unknown {
          throw new Error('boom');
        },
      }),
    ).toBe(false);
  });
});
