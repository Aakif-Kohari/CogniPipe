---
'@cognipipe/core': minor
'@cognipipe/sdk': minor
---

Add shared error-redaction helpers to `@cognipipe/core`, re-exported from `@cognipipe/sdk`: `excerpt`, `redactSecrets`, `boundedErrorText`, `describeReceived`, `sanitizeCause`, plus `MAX_RECEIVED_STRING_CHARS` and `MAX_ERROR_TEXT_CHARS`.

`WorkflowValidator`, `defineConfig()` and `BaseNode.validateConfig()` now bound the rejected value they put in `CogniPipeError.context.received`: long strings are cut to 80 characters and objects/arrays become a type summary (`[Object]`, `[Array(length=3)]`) instead of being copied verbatim. `cognipipe run` prints `err.context` in full, so this closes a real leak for workflows containing a sensitive literal or a large piped-in value. Short scalars are unchanged.
