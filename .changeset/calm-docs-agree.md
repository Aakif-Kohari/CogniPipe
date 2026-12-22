---
'@cognipipe/types': patch
---

Correct the JSDoc for `RetryConfig.attempts` (it is the total number of executions, including the first), `StepConfig.dependsOn` (a dependency that fails with `continueOnError: true` still lets the step run) and `RetryConfig.onUnknownOutcome` (it ends retries for the current run only). Remove references to a `cognipipe list` command that does not exist.
