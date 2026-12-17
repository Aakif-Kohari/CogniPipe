/**
 * @module outcomeUnknown
 *
 * A structured way for a node to say "this step failed, but the request MAY have
 * succeeded on the other side".
 *
 * Non-idempotent writes (posting a Slack message, creating a GitHub comment, a
 * generic HTTP POST) can time out or lose the connection AFTER the server has already
 * acted. The step reports failure, yet re-running it can double-post. A clean
 * failure (the server answered "no") and an unknown outcome (we never heard back)
 * need different handling, so nodes mark the second kind with
 * `context.outcomeUnknown === true` on their `CogniPipeError`.
 *
 * The executor surfaces the flag as `outcomeUnknown` on `StepError` and on the
 * `step:error` event, so a workflow author can decide not to auto-retry.
 */

/** The `CogniPipeError.context` key a node sets to `true` when a failed write's outcome is unknown. */
export const OUTCOME_UNKNOWN_CONTEXT_KEY = 'outcomeUnknown';

/**
 * Returns true when `err` carries `context.outcomeUnknown === true`.
 * Never throws: safe on `null`, primitives and a revoked `Proxy`.
 *
 * @param err - Any caught value.
 * @returns `true` only when the error explicitly reports an unknown outcome.
 *
 * @example
 * ```typescript
 * // The event's own flag also covers an earlier retry attempt; isOutcomeUnknown() inspects one error.
 * executor.on('step:error', ({ stepName, outcomeUnknown }) => {
 *   if (outcomeUnknown) {
 *     console.warn(`"${stepName}" may have taken effect — check before re-running it.`);
 *   }
 * });
 * ```
 */
export function isOutcomeUnknown(err: unknown): boolean {
  try {
    if (err === null || typeof err !== 'object') {
      return false;
    }
    const context = (err as { context?: unknown }).context;
    if (context === null || typeof context !== 'object') {
      return false;
    }
    return (context as Record<string, unknown>)[OUTCOME_UNKNOWN_CONTEXT_KEY] === true;
  } catch {
    return false;
  }
}

/** Transport error codes raised while resolving or connecting, before any request byte is written. */
const PRE_SEND_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/**
 * Returns true only when a `fetch` rejection proves the request was never sent, so it must not be
 * reported as an unknown outcome. Anything unrecognised returns false. Never throws.
 *
 * @param err - The value `fetch` rejected with.
 */
export function isPreSendFailure(err: unknown): boolean {
  try {
    const cause = (err as { cause?: { code?: unknown; message?: unknown } }).cause;
    return (
      cause?.message === 'bad port' ||
      (typeof cause?.code === 'string' && PRE_SEND_CODES.has(cause.code))
    );
  } catch {
    return false;
  }
}
