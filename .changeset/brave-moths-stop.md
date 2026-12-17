---
'@cognipipe/core': minor
'@cognipipe/sdk': minor
'cognipipe': patch
---

A fatal rejection from `run()` now lists every step whose write may have taken effect in `context.outcomeUnknownSteps`, and `cognipipe run` prints their names. A `Retry-After` above 300 s is no longer retried by the step-level `retry:` either. New `isPreSendFailure()` helper so failures that never left the machine are not reported as `outcomeUnknown`. Rejected URL values no longer echo their query string or fragment.
