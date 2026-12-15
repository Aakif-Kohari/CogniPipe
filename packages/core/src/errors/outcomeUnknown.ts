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
