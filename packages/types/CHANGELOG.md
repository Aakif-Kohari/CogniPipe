# @cognipipe/types

## 0.4.0

### Minor Changes

- 28946ed: Workflows can now declare an `outputs:` block that exposes named results of a run, so you no longer need to know the internal `steps.<name>.output` layout. Values keep their type (numbers stay numbers, objects stay objects) and can have a `default`. `cognipipe run` prints them and can save them with `--output-file <path>`. In code, read them from `result.outputs`, which is `{}` when none are declared.

  Also in this release:

  - `--output-file` replaces the file only after a complete write and makes it readable by its owner only (Linux and macOS).
  - `cognipipe run` no longer crashes when a result cannot be shown as JSON, such as a BigInt.
  - Paths no longer resolve inherited methods such as `constructor` or `toString`, in outputs and in `{{ }}`.
  - Validation errors no longer show URL passwords found in output names, output paths or `dependsOn`.
  - A workflow that already had a top-level `outputs` key for another purpose is now validated.

## 0.3.1

### Patch Changes

- 8e90f28: Correct the JSDoc for `RetryConfig.attempts` (it is the total number of executions, including the first), `StepConfig.dependsOn` (a dependency that fails with `continueOnError: true` still lets the step run) and `RetryConfig.onUnknownOutcome` (it ends retries for the current run only). Remove references to a `cognipipe list` command that does not exist.

## 0.3.0

### Minor Changes

- f5525ab: Let a node say that a failed write may already have taken effect. `@cognipipe/core` now exports `OUTCOME_UNKNOWN_CONTEXT_KEY` and `isOutcomeUnknown(err)`. When a step fails and any of its attempts threw a `CogniPipeError` whose `context.outcomeUnknown` is exactly `true`, the `step:error` event (`StepErrorEvent.outcomeUnknown` in `@cognipipe/types`) and the `StepError` entry in `ExecutionResult.stepErrors` carry `outcomeUnknown: true`, so an operator knows that re-running the step can repeat the write. The key is absent for every other failure. The engine's step-level `retry:` still retries by default; set `retry.onUnknownOutcome: 'stop'` to stop it.

  The rejection `run()` throws for a failed step now carries `outcomeUnknown: true` in its `context` too (alongside `runId`), so `cognipipe run` and a scheduler's `onError` see it without a listener. New optional `retry.onUnknownOutcome: 'retry' | 'stop'` (default `'retry'`): with `'stop'` the step-level retry refuses to repeat an attempt that reported an unknown outcome, which is recommended for non-idempotent writes.

- f5525ab: Execution events now carry a `runId` (a UUID generated once per `run()`), and `ExecutionResult` returns the same `runId`, so overlapping runs that share one `WorkflowExecutor` can be told apart. `WorkflowExecutor` gains a public `assertRunnable(config)` (registration + cycle checks without running anything), and `WorkflowScheduler.schedule()` now calls it: a typo'd node type or a cyclic `dependsOn` throws `NODE_NOT_REGISTERED` / `CIRCULAR_DEPENDENCY` when the job is armed instead of at its first fire. **Register every node before calling `schedule()`.** `nextCronRun()` returns `undefined` when `after` falls in a year below 100 instead of silently searching the wrong century.

  **Breaking (typed, pre-1.0):** `runId` is now required on `StepStartEvent`, `StepCompleteEvent`, `StepErrorEvent` and on `ExecutionResult`; code that constructs these objects must add it. The `STEP_EXECUTION_FAILED` rejection from `run()` also carries `runId` in its `context`.

## 0.2.0

### Minor Changes

- 6508d94: Add live per-step execution events to the workflow engine. `WorkflowExecutor` now has typed `on()` and `off()` methods for the `step:start`, `step:complete` and `step:error` events, so you can build logging, progress output and metrics without waiting for `run()` to finish. `on()` returns an unsubscribe function. Events carry the workflow name, step name, node type and ISO 8601 timestamps. `step:complete` carries the exact output, duration and retry count stored in the context, and `step:error` carries the original error plus whether the workflow carried on (`continueOnError`). Listeners can never fail or change a run (async listeners are never awaited, so keep synchronous listeners fast): listener errors are reported as `CogniPipeListenerWarning` process warnings. The event payload types (`StepStartEvent`, `StepCompleteEvent`, `StepErrorEvent`, `ExecutionEventMap`, `ExecutionEventName`, `ExecutionEventListener`) are exported from `@cognipipe/types`. Behavior is unchanged when no listeners are registered.

## 0.1.2

### Patch Changes

- 394f36a: **Breaking (minor while pre-1.0):** `@cognipipe/core` now rejects duplicate step names and dangling `dependsOn` references at validation time, and interpolation inserts objects/arrays as JSON (previously `"[object Object]"` / comma-joined values).

  Also: add READMEs, LICENSE files and npm metadata (homepage, bugs, keywords) so package pages render on npm. core/cli: fix quadratic memory use in cycle detection. node-http: enforce http(s) URLs and correct README examples and error documentation.

## 0.1.1

### Patch Changes

- fe249df: Bump minimum `pnpm` engine requirement to >=11.10.0.

## 0.1.0

### Minor Changes

- 5c2b7a8: Add AiNodeOutput interface with standard token usage and latency metadata for AI provider nodes.
- d3b0a0a: Add RetryConfig-driven step retry to WorkflowExecutor

  WorkflowExecutor now reads 'StepConfig.retry' and retries a step's 'execute()' call up to 'retry.attempts' times on failure, waiting 'retry.delayMs' between attempts (constant for 'linear'/omitted backoff, doubling per attempt for 'exponential'). Retry is fully opt-in — steps without a 'retry' block behave exactly as before.

  'StepResult' gains a new required field 'retryCount: number', recording how many retries occurred before the step's final outcome ('0' = succeeded on first try).

  **Breaking:** 'StepResult.retryCount' is required. Any code constructing 'StepResult' object literals directly (outside 'WorkflowExecutor') must add this field.

- 74f9a19: Add the IExecutionContext interface and introduce an immutable ExecutionContext with interpolation utilities.
- b239f6b: Add 'AiProviderConfig', 'AiRateLimitPolicy', and 'AiProviderCapability' shared interfaces for AI provider nodes.
- 7e35b4c: Implemented WorkflowValidator with Zod schema validation
- 8ed1c97: Add 'BaseNode' abstract class to '@cognipipe/sdk' and the 'IBaseNode'/'CogniNodeMeta' contract to '@cognipipe/types'.

  Every node package under 'nodes/*' can now extend 'BaseNode' and implement 'execute()', with optional 'beforeExecute'/'afterExecute' lifecycle hooks. The protected 'validateConfig()' helper wraps Zod's '.safeParse()' and throws a consistent 'CogniPipeError(NODE_CONFIG_INVALID)' instead of a raw 'ZodError', matching 'WorkflowValidator''s existing error-formatting convention.

  'IBaseNode' lives in '@cognipipe/types' (not '@cognipipe/sdk') so '@cognipipe/core''s future 'NodeRegistry' can type-check node instances without creating a circular 'types ← core ← sdk ← core' dependency.

### Patch Changes

- 7c76492: add "type": "module" for ESM consistency
- 5a956ab: Add engines field declaring Node.js >=22.0.0 and pnpm >=9.0.0 requirements to match root package.json
- d28df2f: Fix ERR_MODULE_NOT_FOUND when consuming compiled ESM output under Node's native module loader. Relative imports across all packages were missing explicit .js extensions — TypeScript's `bundler` moduleResolution compiled these without error, but Node's native ESM resolver requires an exact extension on every relative specifier and has no fallback. Jest's more lenient resolver masked this in every test run, so it was never caught until a real `node dist/index.js` invocation surfaced it. Fixed by adding .js extensions to all relative imports and adding a `moduleNameMapper` to each ESM-mode/CJS-transform Jest config so `ts-jest` can still resolve the real .ts source files despite the literal .js specifiers.
- 44adfa0: Configured OIDC trusted publishing infrastructure

  - Bump pnpm to v10.34.5 and pin Node to v22.14.0 across CI and .nvmrc
  - Add publishConfig.access and files field to all publishable packages
  - Mark stub node packages as private to prevent accidental publishing
  - Update release.yml to use OIDC id-token auth instead of NPM_TOKEN
  - Force npm CLI upgrade in CI to fix known OIDC fallback bug

- 15ed5ed: Adds comprehensive JSDoc documentation to every exported symbol in `packages/types/src/`. Before this PR, contributors implementing `WorkflowExecutor`, `WorkflowValidator`, or any new node package had noinline hover documentation — they had to read raw TypeScript and guessintent. After this PR, every IDE user across the monorepo gets accuratedocumentation on every interface, type, and field immediately.This is a **documentation-only change** — no runtime behaviour, no newexports, no dependencies added.
