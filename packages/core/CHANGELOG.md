# @cognipipe/core

## 0.9.1

### Patch Changes

- 10652b7: A step retry delay longer than about 24.8 days no longer retries after 1 ms. It now waits for the longest time a Node.js timer can hold.

## 0.9.0

### Minor Changes

- 28946ed: Workflows can now declare an `outputs:` block that exposes named results of a run, so you no longer need to know the internal `steps.<name>.output` layout. Values keep their type (numbers stay numbers, objects stay objects) and can have a `default`. `cognipipe run` prints them and can save them with `--output-file <path>`. In code, read them from `result.outputs`, which is `{}` when none are declared.

  Also in this release:

  - `--output-file` replaces the file only after a complete write and makes it readable by its owner only (Linux and macOS).
  - `cognipipe run` no longer crashes when a result cannot be shown as JSON, such as a BigInt.
  - Paths no longer resolve inherited methods such as `constructor` or `toString`, in outputs and in `{{ }}`.
  - Validation errors no longer show URL passwords found in output names, output paths or `dependsOn`.
  - A workflow that already had a top-level `outputs` key for another purpose is now validated.

### Patch Changes

- Updated dependencies [28946ed]
  - @cognipipe/types@0.4.0

## 0.8.0

### Minor Changes

- 8e90f28: Ship a JSON Schema for `workflow.yaml`. Editors with a YAML language server (such as VS Code's Red Hat YAML extension) now offer autocomplete, hover documentation and inline validation for workflow files: add `# yaml-language-server: $schema=https://raw.githubusercontent.com/Aakif-Kohari/CogniPipe/main/packages/core/schema/workflow.schema.json` near the top of your `workflow.yaml` (before any content). The schema is generated from the engine's own validation schema, so it follows its structural rules, is published as `@cognipipe/core/workflow.schema.json`, and is available in code through the new `getWorkflowJsonSchema()` export. Rules that span steps (unique step names, `dependsOn` pointing at an existing step) cannot be expressed in JSON Schema, so the editor will not flag them; the engine reports them when you run the workflow or `cognipipe test`. Unknown keys are not flagged either, because the engine ignores them. The hosted schema URL follows `main`; to match an installed release, use the copy published inside `@cognipipe/core`.

### Patch Changes

- Updated dependencies [8e90f28]
  - @cognipipe/types@0.3.1

## 0.7.2

### Patch Changes

- 54b8faa: Clearer error messages. A workflow with a missing or wrongly typed field now tells you what to fix, for example a step without `uses` asks for a package name such as "@cognipipe/node-http" instead of printing "Invalid input: expected string, received undefined". Long step names, `dependsOn` targets and node error text are cut short in messages, and parse, cron, schedule, template, node-config, rate-limit-policy and step-failure messages now end with a short hint. Error codes and error details are unchanged.

## 0.7.1

### Patch Changes

- 3f52ebb: Reword NODE_NOT_REGISTERED to be actionable for both audiences: CLI users are told to install the package in the same project as cognipipe; engine embedders keep the registry.register guidance.

## 0.7.0

### Minor Changes

- f5525ab: A fatal rejection from `run()` now lists every step whose write may have taken effect in `context.outcomeUnknownSteps`, and `cognipipe run` prints their names. A `Retry-After` above 300 s is no longer retried by the step-level `retry:` either. New `isPreSendFailure()` helper so failures that never left the machine are not reported as `outcomeUnknown`. Rejected URL values no longer echo their query string or fragment.
- f5525ab: Let a node say that a failed write may already have taken effect. `@cognipipe/core` now exports `OUTCOME_UNKNOWN_CONTEXT_KEY` and `isOutcomeUnknown(err)`. When a step fails and any of its attempts threw a `CogniPipeError` whose `context.outcomeUnknown` is exactly `true`, the `step:error` event (`StepErrorEvent.outcomeUnknown` in `@cognipipe/types`) and the `StepError` entry in `ExecutionResult.stepErrors` carry `outcomeUnknown: true`, so an operator knows that re-running the step can repeat the write. The key is absent for every other failure. The engine's step-level `retry:` still retries by default; set `retry.onUnknownOutcome: 'stop'` to stop it.

  The rejection `run()` throws for a failed step now carries `outcomeUnknown: true` in its `context` too (alongside `runId`), so `cognipipe run` and a scheduler's `onError` see it without a listener. New optional `retry.onUnknownOutcome: 'retry' | 'stop'` (default `'retry'`): with `'stop'` the step-level retry refuses to repeat an attempt that reported an unknown outcome, which is recommended for non-idempotent writes.

- f5525ab: Execution events now carry a `runId` (a UUID generated once per `run()`), and `ExecutionResult` returns the same `runId`, so overlapping runs that share one `WorkflowExecutor` can be told apart. `WorkflowExecutor` gains a public `assertRunnable(config)` (registration + cycle checks without running anything), and `WorkflowScheduler.schedule()` now calls it: a typo'd node type or a cyclic `dependsOn` throws `NODE_NOT_REGISTERED` / `CIRCULAR_DEPENDENCY` when the job is armed instead of at its first fire. **Register every node before calling `schedule()`.** `nextCronRun()` returns `undefined` when `after` falls in a year below 100 instead of silently searching the wrong century.

  **Breaking (typed, pre-1.0):** `runId` is now required on `StepStartEvent`, `StepCompleteEvent`, `StepErrorEvent` and on `ExecutionResult`; code that constructs these objects must add it. The `STEP_EXECUTION_FAILED` rejection from `run()` also carries `runId` in its `context`.

- f5525ab: Add shared error-redaction helpers to `@cognipipe/core`, re-exported from `@cognipipe/sdk`: `excerpt`, `redactSecrets`, `boundedErrorText`, `describeReceived`, `sanitizeCause`, plus `MAX_RECEIVED_STRING_CHARS` and `MAX_ERROR_TEXT_CHARS`.

  `WorkflowValidator`, `defineConfig()` and `BaseNode.validateConfig()` now bound the rejected value they put in `CogniPipeError.context.received`: long strings are cut to 80 characters and objects/arrays become a type summary (`[Object]`, `[Array(length=3)]`) instead of being copied verbatim. `cognipipe run` prints `err.context` in full, so this closes a real leak for workflows containing a sensitive literal or a large piped-in value. Short scalars are unchanged.

### Patch Changes

- Updated dependencies [f5525ab]
- Updated dependencies [f5525ab]
  - @cognipipe/types@0.3.0

## 0.6.1

### Patch Changes

- a482273: Make `CogniPipeError` messages more actionable.

## 0.6.0

### Minor Changes

- 6508d94: Add live per-step execution events to the workflow engine. `WorkflowExecutor` now has typed `on()` and `off()` methods for the `step:start`, `step:complete` and `step:error` events, so you can build logging, progress output and metrics without waiting for `run()` to finish. `on()` returns an unsubscribe function. Events carry the workflow name, step name, node type and ISO 8601 timestamps. `step:complete` carries the exact output, duration and retry count stored in the context, and `step:error` carries the original error plus whether the workflow carried on (`continueOnError`). Listeners can never fail or change a run (async listeners are never awaited, so keep synchronous listeners fast): listener errors are reported as `CogniPipeListenerWarning` process warnings. The event payload types (`StepStartEvent`, `StepCompleteEvent`, `StepErrorEvent`, `ExecutionEventMap`, `ExecutionEventName`, `ExecutionEventListener`) are exported from `@cognipipe/types`. Behavior is unchanged when no listeners are registered.

### Patch Changes

- Updated dependencies [6508d94]
  - @cognipipe/types@0.2.0

## 0.5.0

### Minor Changes

- 1b0ffbd: Add `WorkflowScheduler` for cron-based workflow triggering. Schedule any validated workflow with a standard 5-field cron expression and it runs automatically through a `WorkflowExecutor`:

  ```ts
  import { WorkflowScheduler } from '@cognipipe/core';

  const scheduler = new WorkflowScheduler(executor);
  scheduler.schedule(config, '0 9 * * 1-5', { id: 'weekday-report' });
  ```

  Every scheduled run receives a reserved `trigger` value (`{ type: 'schedule', cron, scheduledAt }`), so steps can use `{{ trigger.scheduledAt }}`. The scheduler ships with a zero-dependency cron parser (`parseCron` and `nextCronRun`), UTC or host-local time, overlap control (`skip` or `allow`), per-job `onComplete` and `onError` callbacks (sync or async), and a new `SCHEDULE_INVALID` error code. Options are captured when `schedule()` is called. A failed run is reported but never stops the schedule. Missed runs are not backfilled: if the process was suspended, at most one overdue run is dispatched on resumption (for the first missed tick, with its original `scheduledAt`) and the other missed ticks are skipped. In host-local mode, a daylight-saving gap shifts a skipped wall time forward by the gap, and the repeated hour of a fall-back is not run twice, so a sub-hourly local schedule pauses during it. Use UTC when you need a steady cadence.

## 0.4.2

### Patch Changes

- 8f7a64b: Fix `WorkflowExecutor` config interpolation mangling non-plain objects. A `Date`, `Map`, `Set`, `RegExp`, typed array or class instance in a step's config used to be rebuilt as a plain object from its own enumerable entries (empty for a `Date`, `Map`, `Set` or `RegExp`, index keys for a typed array), losing its prototype and methods. It now reaches the node unchanged, by reference. Only plain objects and arrays are walked, so `{{ }}` tokens inside a non-plain object's own fields are no longer interpolated: move token-bearing fields into a plain config object, or resolve them before constructing the instance. This affects configs built in code and YAML parsed with a schema that yields non-plain values (e.g. js-yaml's `YAML11_SCHEMA`, which parses timestamps as `Date`; the default schema leaves them as strings).

## 0.4.1

### Patch Changes

- 3d877ba: Add regression coverage for `WorkflowExecutor` `continueOnError` semantics across lifecycle hooks, error ordering, explicit false values, and upfront failures.

## 0.4.0

### Minor Changes

- 394f36a: **Breaking (minor while pre-1.0):** `@cognipipe/core` now rejects duplicate step names and dangling `dependsOn` references at validation time, and interpolation inserts objects/arrays as JSON (previously `"[object Object]"` / comma-joined values).

  Also: add READMEs, LICENSE files and npm metadata (homepage, bugs, keywords) so package pages render on npm. core/cli: fix quadratic memory use in cycle detection. node-http: enforce http(s) URLs and correct README examples and error documentation.

### Patch Changes

- Updated dependencies [394f36a]
  - @cognipipe/types@0.1.2

## 0.3.1

### Patch Changes

- fe249df: Bump minimum `pnpm` engine requirement to >=11.10.0.
- Updated dependencies [fe249df]
  - @cognipipe/types@0.1.1

## 0.3.0

### Minor Changes

- 75137a0: Implement DAG-based parallel step execution. Steps without unmet `dependsOn` entries now run concurrently.

## 0.2.1

### Patch Changes

- 0955fae: Close remaining test coverage gaps; no runtime behavior change.

## 0.2.0

### Minor Changes

- 2390241: Implement circular dependency detection for the DAG executor.

## 0.1.1

### Patch Changes

- 3dcf01f: Add fast-check property-based fuzz tests for interpolation engine.

## 0.1.0

### Minor Changes

- b46a784: Add 'WorkflowExecutor' for sequential workflow execution with context passing.

  This introduces the core runtime responsible for executing validated workflows step by step. The executor performs upfront node validation, interpolates step configuration using the execution context, executes node lifecycle hooks, stores step outputs for downstream steps, and supports 'continueOnError' with structured per-step error reporting.

  Also exports the new 'WorkflowExecutor', 'ExecutionResult', and 'StepError' APIs, with comprehensive test coverage for sequential execution, interpolation, lifecycle hooks, validation, and error handling.

- 52aeea5: Add WorkflowParser. Read .yaml/.yml/.json file or string, make unknown object. Throw CogniPipeError (WORKFLOW_PARSE_ERROR) on bad ext, missing file, empty content, bad syntax, null doc.
- d3b0a0a: Add RetryConfig-driven step retry to WorkflowExecutor

  WorkflowExecutor now reads 'StepConfig.retry' and retries a step's 'execute()' call up to 'retry.attempts' times on failure, waiting 'retry.delayMs' between attempts (constant for 'linear'/omitted backoff, doubling per attempt for 'exponential'). Retry is fully opt-in — steps without a 'retry' block behave exactly as before.

  'StepResult' gains a new required field 'retryCount: number', recording how many retries occurred before the step's final outcome ('0' = succeeded on first try).

  **Breaking:** 'StepResult.retryCount' is required. Any code constructing 'StepResult' object literals directly (outside 'WorkflowExecutor') must add this field.

- 74f9a19: Add the IExecutionContext interface and introduce an immutable ExecutionContext with interpolation utilities.
- 31e1750: Implement CogniPipeError custom error class with error codes
- 7e35b4c: Implemented WorkflowValidator with Zod schema validation
- 41e4c4a: Add NodeRegistry. Registers, resolves, and instantiates node constructors by type string. Throws CogniPipeError (NODE_NOT_REGISTERED / NODE_INSTANTIATION_FAILED) on bad lookups or constructor failures.

### Patch Changes

- 0cdaffc: Add WorkflowParser → WorkflowValidator integration tests covering the parse-then-validate pipeline with spy assertions and no module mocks.
- 35fe8b6: Expand ExecutionContext test suite to cover has() truthy branch, get() missing-key undefined, toJSON() of empty/accumulated state, and multi-step accumulation under the steps namespace.
- b98eacb: Expanded WorkflowValidator test suite with edge-case and error structure coverage.
- 5a956ab: Add engines field declaring Node.js >=22.0.0 and pnpm >=9.0.0 requirements to match root package.json
- d28df2f: Fix ERR_MODULE_NOT_FOUND when consuming compiled ESM output under Node's native module loader. Relative imports across all packages were missing explicit .js extensions — TypeScript's `bundler` moduleResolution compiled these without error, but Node's native ESM resolver requires an exact extension on every relative specifier and has no fallback. Jest's more lenient resolver masked this in every test run, so it was never caught until a real `node dist/index.js` invocation surfaced it. Fixed by adding .js extensions to all relative imports and adding a `moduleNameMapper` to each ESM-mode/CJS-transform Jest config so `ts-jest` can still resolve the real .ts source files despite the literal .js specifiers.
- 44adfa0: Configured OIDC trusted publishing infrastructure

  - Bump pnpm to v10.34.5 and pin Node to v22.14.0 across CI and .nvmrc
  - Add publishConfig.access and files field to all publishable packages
  - Mark stub node packages as private to prevent accidental publishing
  - Update release.yml to use OIDC id-token auth instead of NPM_TOKEN
  - Force npm CLI upgrade in CI to fix known OIDC fallback bug

- 8ed1c97: Add a CommonJS build ('dist/cjs') alongside the existing ESM build, with a 'require' condition in 'exports'. '@cognipipe/core''s 'package.json' previously only exported an 'import' condition, so any consumer using CommonJS-style 'require()' — including Jest tests compiled by 'ts-jest' to CommonJS — failed to resolve the package. '@cognipipe/sdk''s new 'BaseNode' (added in this PR) is the first in-repo consumer to hit this via a real runtime import.
- ab19f15: Fix ReDoS vulnerability in template interpolation regex (CWE-1333)
- Updated dependencies [7c76492]
- Updated dependencies [5c2b7a8]
- Updated dependencies [d3b0a0a]
- Updated dependencies [74f9a19]
- Updated dependencies [5a956ab]
- Updated dependencies [b239f6b]
- Updated dependencies [d28df2f]
- Updated dependencies [44adfa0]
- Updated dependencies [15ed5ed]
- Updated dependencies [7e35b4c]
- Updated dependencies [8ed1c97]
  - @cognipipe/types@0.1.0
