import { describe, expect, it } from '@jest/globals';
import { RateLimitError, parseRetryAfter } from '../RetryManager.js';

describe('Retry-After hardening', () => {
  it('ignores a delay too large to represent', () => {
    expect(parseRetryAfter('9'.repeat(400))).toBeNull();
  });

  it('keeps the raw header readable but not enumerable', () => {
    const error = new RateLimitError('limited', '5');

    expect(error.retryAfterHeader).toBe('5');
    expect(Object.keys(error)).not.toContain('retryAfterHeader');
  });
});
