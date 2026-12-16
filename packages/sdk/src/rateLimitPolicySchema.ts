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
export const RateLimitPolicySchema = z.object({
  /** Maximum retry attempts after a 429. Between 1 and 10. */
  maxRetries: z.number().int().min(1).max(10),
  /** Base delay before the first retry, doubled on each later retry. 100–60 000 ms. */
  initialDelayMs: z.number().int().min(100).max(60_000),
  /** Honour the provider's `Retry-After` header. Defaults to true when omitted. */
  respectRetryAfter: z.boolean().optional(),
});
