import { isCogniPipeError, COGNIPIPE_ERROR_CODES } from '@cognipipe/core';
import type { AiRateLimitPolicy } from '@cognipipe/types';
import { RateLimitError, RetryManager } from '../RetryManager';
import { RateLimitPolicySchema } from '../rateLimitPolicySchema';

describe('RateLimitError', () => {
  it('is an Error with status 429 and a stable name', () => {
    const err = new RateLimitError('Rate limited.');

    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('RateLimitError');
    expect(err.status).toBe(429);
    expect(err.message).toBe('Rate limited.');
  });

  it('keeps a non-empty Retry-After header verbatim', () => {
    expect(new RateLimitError('x', '120').retryAfterHeader).toBe('120');
  });

  it.each([[null], [undefined], ['']])(
    'leaves retryAfterHeader unset for %p',
    (header: string | null | undefined) => {
      const err = new RateLimitError('x', header);

      expect(err.retryAfterHeader).toBeUndefined();
      expect(Object.hasOwn(err, 'retryAfterHeader')).toBe(false);
    },
  );

  describe('with RetryManager', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('is retried, and honours its Retry-After header', async () => {
      const fn = jest
        .fn<Promise<string>, []>()
        .mockRejectedValueOnce(new RateLimitError('slow down', '2'))
        .mockResolvedValueOnce('ok');
      const policy: AiRateLimitPolicy = { maxRetries: 3, initialDelayMs: 10_000 };

      const pending = RetryManager.execute(fn, policy);
      await jest.advanceTimersByTimeAsync(1_999);
      expect(fn).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);

      await expect(pending).resolves.toBe('ok');
      expect(fn).toHaveBeenCalledTimes(2);
    });

    it('exhausts into STEP_EXECUTION_FAILED with the RateLimitError as cause', async () => {
      expect.assertions(4);
      const limited = new RateLimitError('slow down');
      const fn = jest.fn<Promise<string>, []>().mockRejectedValue(limited);
      const policy: AiRateLimitPolicy = { maxRetries: 1, initialDelayMs: 100 };

      const pending = RetryManager.execute(fn, policy).catch((err: unknown) => err);
      await jest.advanceTimersByTimeAsync(1_000);
      const err = await pending;

      expect(isCogniPipeError(err)).toBe(true);
      if (!isCogniPipeError(err)) {
        return;
      }
      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(err.cause).toBe(limited);
      expect(fn).toHaveBeenCalledTimes(2);
    });
  });
});

describe('RateLimitPolicySchema', () => {
  it('accepts a minimal valid policy', () => {
    expect(RateLimitPolicySchema.parse({ maxRetries: 3, initialDelayMs: 1000 })).toEqual({
      maxRetries: 3,
      initialDelayMs: 1000,
    });
  });

  it('accepts respectRetryAfter true and false', () => {
    expect(
      RateLimitPolicySchema.parse({ maxRetries: 1, initialDelayMs: 100, respectRetryAfter: false }),
    ).toEqual({ maxRetries: 1, initialDelayMs: 100, respectRetryAfter: false });
    expect(
      RateLimitPolicySchema.parse({ maxRetries: 10, initialDelayMs: 100, respectRetryAfter: true })
        .respectRetryAfter,
    ).toBe(true);
  });

  it.each([
    ['maxRetries below 1', { maxRetries: 0, initialDelayMs: 1000 }],
    ['maxRetries above 10', { maxRetries: 11, initialDelayMs: 1000 }],
    ['a fractional maxRetries', { maxRetries: 1.5, initialDelayMs: 1000 }],
    ['initialDelayMs below 100', { maxRetries: 3, initialDelayMs: 99 }],
    ['a fractional initialDelayMs', { maxRetries: 3, initialDelayMs: 100.5 }],
    ['a missing maxRetries', { initialDelayMs: 1000 }],
    ['a missing initialDelayMs', { maxRetries: 3 }],
    ['a string maxRetries', { maxRetries: '3', initialDelayMs: 1000 }],
    [
      'a non-boolean respectRetryAfter',
      { maxRetries: 3, initialDelayMs: 1000, respectRetryAfter: 'yes' },
    ],
  ])('rejects %s', (_label, value) => {
    expect(RateLimitPolicySchema.safeParse(value).success).toBe(false);
  });
});
