---
'@cognipipe/core': minor
'@cognipipe/types': minor
---

Let a node say that a failed write may already have taken effect. `@cognipipe/core` now exports `OUTCOME_UNKNOWN_CONTEXT_KEY` and `isOutcomeUnknown(err)`. When a step fails and any of its attempts threw a `CogniPipeError` whose `context.outcomeUnknown` is exactly `true`, the `step:error` event (`StepErrorEvent.outcomeUnknown` in `@cognipipe/types`) and the `StepError` entry in `ExecutionResult.stepErrors` carry `outcomeUnknown: true`, so an operator knows that re-running the step can repeat the write. The key is absent for every other failure. The engine's step-level `retry:` still retries by default; set `retry.onUnknownOutcome: 'stop'` to stop it.

The rejection `run()` throws for a failed step now carries `outcomeUnknown: true` in its `context` too (alongside `runId`), so `cognipipe run` and a scheduler's `onError` see it without a listener. New optional `retry.onUnknownOutcome: 'retry' | 'stop'` (default `'retry'`): with `'stop'` the step-level retry refuses to repeat an attempt that reported an unknown outcome, which is recommended for non-idempotent writes.
