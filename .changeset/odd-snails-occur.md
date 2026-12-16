---
'@cognipipe/core': minor
'@cognipipe/types': minor
---

Execution events now carry a `runId` (a UUID generated once per `run()`), and `ExecutionResult` returns the same `runId`, so overlapping runs that share one `WorkflowExecutor` can be told apart. `WorkflowExecutor` gains a public `assertRunnable(config)` (registration + cycle checks without running anything), and `WorkflowScheduler.schedule()` now calls it: a typo'd node type or a cyclic `dependsOn` throws `NODE_NOT_REGISTERED` / `CIRCULAR_DEPENDENCY` when the job is armed instead of at its first fire. **Register every node before calling `schedule()`.** `nextCronRun()` returns `undefined` when `after` falls in a year below 100 instead of silently searching the wrong century.

**Breaking (typed, pre-1.0):** `runId` is now required on `StepStartEvent`, `StepCompleteEvent`, `StepErrorEvent` and on `ExecutionResult`; code that constructs these objects must add it. The `STEP_EXECUTION_FAILED` rejection from `run()` also carries `runId` in its `context`.
