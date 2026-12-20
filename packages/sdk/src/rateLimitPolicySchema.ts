/**
 * @module rateLimitPolicySchema
 *
 * Zod schema for the opt-in `rateLimitPolicy` config block shared by every node that wires
 * {@link RetryManager}. It mirrors the `AiRateLimitPolicy` interface in `@cognipipe/types`.
 */

import { z } from 'zod';

/**
 * Validates `rateLimitPolicy`: how many times to retry an HTTP 429, the base backoff delay,
 * and whether to honour the provider's `Retry-After` header.
 *
 * Omitting `rateLimitPolicy` from a node's config keeps the previous behaviour: a 429 is
 * reported immediately as `STEP_EXECUTION_FAILED`.
 *
 * @example
 * ```yaml
 * config:
 *   rateLimitPolicy:
 *     maxRetries: 3
 *     initialDelayMs: 1000
 *     respectRetryAfter: true
 * ```
 */
export const RateLimitPolicySchema = z.object(
  {
    /** Maximum retry attempts after a 429. Between 1 and 10. */
    maxRetries: z
      .number({ error: '"rateLimitPolicy.maxRetries" must be a number' })
      .int({ error: '"rateLimitPolicy.maxRetries" must be a whole number' })
      .min(1, '"rateLimitPolicy.maxRetries" must be between 1 and 10')
      .max(10, '"rateLimitPolicy.maxRetries" must be between 1 and 10'),
    /** Base delay before the first retry, doubled on each later retry. 100–60 000 ms. */
    initialDelayMs: z
      .number({ error: '"rateLimitPolicy.initialDelayMs" must be a number of milliseconds' })
      .int({ error: '"rateLimitPolicy.initialDelayMs" must be a whole number of milliseconds' })
      .min(100, '"rateLimitPolicy.initialDelayMs" must be between 100 and 60000 milliseconds')
      .max(60_000, '"rateLimitPolicy.initialDelayMs" must be between 100 and 60000 milliseconds'),
    /** Honour the provider's `Retry-After` header. Defaults to true when omitted. */
    respectRetryAfter: z
      .boolean({ error: '"rateLimitPolicy.respectRetryAfter" must be a boolean (true or false)' })
      .optional(),
  },
  { error: '"rateLimitPolicy" must be an object with "maxRetries" and "initialDelayMs"' },
);
