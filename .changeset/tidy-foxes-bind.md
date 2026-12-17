---
'@cognipipe/sdk': minor
---

Add credential-destination allow-lists and opt-in rate-limit retries for integration nodes. `assertCredentialEnvAllowed()` and `assertCredentialHostAllowed()` let a node refuse to read an environment variable, or send a credential to a host, that the operator has not approved. The policy comes from the process environment (`COGNIPIPE_ALLOWED_ENV_VARS`, `COGNIPIPE_ALLOWED_HOSTS`), never from the untrusted workflow file; unset or blank means no restriction, so existing workflows are unaffected. Also new: `RateLimitPolicySchema` (the shared `rateLimitPolicy` config shape) and `RateLimitError`, which `RetryManager.execute()` retries on HTTP 429 with exponential backoff and `Retry-After` support. `OUTCOME_UNKNOWN_CONTEXT_KEY` and `isOutcomeUnknown` are re-exported from `@cognipipe/core`.

Also new: `readHeaderSafeCredential()` (trims a header credential and rejects whitespace, control and non-ASCII characters with `NODE_CONFIG_INVALID` before any request; the value is never echoed) and `MAX_RETRY_AFTER_MS`. `RetryManager` now refuses a provider `Retry-After` longer than 300 s (it fails with `STEP_EXECUTION_FAILED` instead of sleeping), and `RateLimitPolicySchema.initialDelayMs` is capped at 60 000.
