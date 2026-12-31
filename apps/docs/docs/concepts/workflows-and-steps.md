---
title: Workflows and Steps
sidebar_position: 1
---

A **workflow** is a file that describes a pipeline of **steps**, and each step runs exactly one
[node](./nodes.md). This page is the reference for `workflow.yaml`: every field, how steps are
scheduled, how data moves between them, and what happens when something fails. If you have not run
a workflow yet, start with [Getting Started](../getting-started.md).

The examples use the published `@cognipipe/node-http` node. Install it in the same project as the
CLI, as Getting Started shows.

## Anatomy of a workflow file

A workflow is written in YAML (`.yaml` or `.yml`) or JSON (`.json`). The engine validates the whole
file's structure before any step runs. Each node checks its own `config` later, when its step runs.

```yaml title="workflow.yaml"
name: hello-world
version: '1.0.0'
description: Fetch a random cat fact.
steps:
  - name: fetch-fact
    uses: '@cognipipe/node-http'
    config:
      url: 'https://catfact.ninja/fact'
      method: GET
```

| Field         | Type   | Required | Meaning                                                            |
| ------------- | ------ | -------- | ------------------------------------------------------------------ |
| `name`        | string | yes      | Non-empty name of the workflow. Used in logs and error messages.   |
| `version`     | string | yes      | The version of _your workflow_, as `x.y.z`.                        |
| `description` | string | no       | What the workflow does.                                            |
| `steps`       | array  | yes      | The steps to run. At least one.                                    |
| `outputs`     | object | no       | Named results of a run. See [Workflow outputs](#workflow-outputs). |

`version` is three numbers separated by dots, with no `v` prefix and no pre-release suffix. With
`version: v1.0.0`, `cognipipe test` reports:

```text
Structure         ❌ Workflow validation failed at "version": Workflow "version" must follow semver (e.g. "1.0.0"). Received: "v1.0.0".
Result: 1 error — workflow is not ready to run.
```

:::warning

Unknown keys in the workflow, a step or `retry` are ignored. A misspelled field such as
`continueOnerror` is dropped without any message, so check your field names against the tables on
this page.

:::

## Anatomy of a step

Every entry in `steps` has the same shape. This workflow uses every step field:

```yaml title="workflow.yaml"
name: share-a-fact
version: '1.0.0'
steps:
  - name: fetch-fact
    uses: '@cognipipe/node-http'
    config:
      url: 'https://catfact.ninja/fact'
      method: GET

  - name: send-fact
    uses: '@cognipipe/node-http'
    dependsOn: ['fetch-fact']
    continueOnError: false
    retry:
      attempts: 3
      delayMs: 1000
      backoff: exponential
      onUnknownOutcome: stop
    config:
      url: 'https://postman-echo.com/post'
      method: POST
      headers:
        Content-Type: 'text/plain'
      body: '{{ steps.fetch-fact.output.body.fact }}'
```

| Field             | Type     | Required | Default | Meaning                                                                        |
| ----------------- | -------- | -------- | ------- | ------------------------------------------------------------------------------ |
| `name`            | string   | yes      | none    | Unique id of the step. Must match `/^[a-z][a-z0-9-_]*$/`.                      |
| `uses`            | string   | yes      | none    | The node type to run, normally the npm package name. Must be registered.       |
| `config`          | object   | no       | `{}`    | Settings for the node. `{{ }}` expressions are resolved before it gets them.   |
| `dependsOn`       | string[] | no       | none    | Steps that must finish before this one starts.                                 |
| `continueOnError` | boolean  | no       | `false` | Keep the workflow going if this step fails. See [Failures](#failure-handling). |
| `retry`           | object   | no       | none    | Retry policy. Without it the step is attempted once. See [Retries](#retries).  |

A step name starts with a lowercase letter, followed by lowercase letters, digits, hyphens or
underscores. Duplicate names, and `dependsOn` entries that name no step, are rejected at validation.

## How steps are scheduled

The executor runs the steps as a **directed acyclic graph (DAG)**, not from top to bottom:

- A step with no `dependsOn` starts immediately, **in parallel** with every other such step.
- A step waits for everything in its `dependsOn`. A dependency counts as finished when it succeeds,
  or when it fails and has `continueOnError: true`.
- Declaration order does not decide execution order. A step may depend on one declared later.

:::warning

Steps run in parallel unless you say otherwise. A step that reads another step's output must list
that step in `dependsOn`, directly or through a chain of dependencies.

:::

In this diamond, `left` and `right` run concurrently after `start`, and `join` waits for both:

```text
      start
     /     \
  left     right
     \     /
      join
```

```yaml title="workflow.yaml"
name: diamond
version: '1.0.0'
steps:
  - name: start
    uses: '@cognipipe/node-http'
    config:
      url: 'https://catfact.ninja/fact'
      method: GET

  - name: left
    uses: '@cognipipe/node-http'
    dependsOn: ['start']
    config:
      url: 'https://postman-echo.com/post'
      method: POST
      headers:
        Content-Type: 'text/plain'
      body: 'left says: {{ steps.start.output.body.fact }}'

  - name: right
    uses: '@cognipipe/node-http'
    dependsOn: ['start']
    config:
      url: 'https://postman-echo.com/post'
      method: POST
      headers:
        Content-Type: 'text/plain'
      body: 'right says: {{ steps.start.output.body.fact }}'

  - name: join
    uses: '@cognipipe/node-http'
    dependsOn: ['left', 'right']
    config:
      url: 'https://postman-echo.com/post'
      method: POST
      headers:
        Content-Type: 'text/plain'
      body: '{{ steps.left.output.body.data }} / {{ steps.right.output.body.data }}'
```

`cognipipe test` prints one valid order. At run time `left` and `right` overlap:

```text
Execution order:
  1. start (@cognipipe/node-http)
  2. left  (@cognipipe/node-http)
  3. right (@cognipipe/node-http)
  4. join  (@cognipipe/node-http)
```

### Cycles

Cycles, and `dependsOn` entries that name no step, are rejected **before anything runs**. Here `a` and `b`
depend on each other:

```yaml title="workflow.yaml"
name: cycle
version: '1.0.0'
steps:
  - name: a
    uses: '@cognipipe/node-http'
    dependsOn: ['b']
    config:
      url: 'https://catfact.ninja/fact'

  - name: b
    uses: '@cognipipe/node-http'
    dependsOn: ['a']
    config:
      url: 'https://catfact.ninja/fact'
```

`cognipipe test workflow.yaml` reports it:

```text
Circular deps     ❌ 1 cycle detected
                  ❌ Circular dependency: a → b → a
```

`cognipipe run workflow.yaml` starts no step:

```text
❌ [CIRCULAR_DEPENDENCY] Workflow "cycle" has a circular dependency: Circular dependency: a → b → a. Reorganize the dependsOn graph to eliminate the cycle.
   Details: {
  "cycles": [
    "Circular dependency: a → b → a"
  ]
}
```

## Passing data between steps

When a step succeeds, its result is stored under `steps.<step-name>`. Later steps read it with a
`{{ steps.<step-name>.output.<path> }}` expression in their `config`. Every string value in the
config is interpolated, including strings nested in objects and arrays. Other values are passed
through unchanged.

| Field         | Meaning                                                 |
| ------------- | ------------------------------------------------------- |
| `output`      | What the node returned. Each node defines its own keys. |
| `completedAt` | ISO 8601 timestamp of completion.                       |
| `durationMs`  | Time spent across all attempts and retry delays.        |
| `retryCount`  | Retries after the first attempt (`0` if it worked).     |

Paths use dots and array indexes, and step names may contain hyphens:

```text
{{ steps.fetch-fact.output.body.fact }}            nested fields
{{ steps.list-issues.output.issues[0].title }}     array index
```

:::note

The result of `{{ }}` is always **text**. Numbers and booleans go through `String()`, and objects
and arrays are inserted as JSON (`{"a":1}`). The node receives a string, never a live object, so
prefer scalar leaf values. A node that expects a number must convert it. A value that cannot be
turned into JSON fails with `INTERPOLATION_ERROR`.

:::

A missing path or a `null` value is an `INTERPOLATION_ERROR`, and so is `{{ }}` with only spaces
inside. A missing value never turns into the text `undefined`. Braces with nothing at all between
them, `{{}}`, are not an expression and are left as they are.

### Depend on what you read

Only read steps that your step depends on, directly or transitively. That is the one way to be sure
they have finished when your step starts. A finished step still has no result if it failed with
[`continueOnError`](#failure-handling).

`cognipipe test` enforces this rule for `{{ }}` expressions, and for a config value that is itself a
path to a step, such as `inputPath: steps.fetch-fact.output.body` in the transform node.
`cognipipe run` does not check it: a read without `dependsOn` fails or succeeds depending on timing.

This is the `share-a-fact` workflow with `dependsOn` removed:

```yaml title="workflow.yaml"
name: share-a-fact
version: '1.0.0'
steps:
  - name: fetch-fact
    uses: '@cognipipe/node-http'
    config:
      url: 'https://catfact.ninja/fact'
      method: GET

  - name: send-fact
    uses: '@cognipipe/node-http'
    config:
      url: 'https://postman-echo.com/post'
      method: POST
      headers:
        Content-Type: 'text/plain'
      body: '{{ steps.fetch-fact.output.body.fact }}'
```

`cognipipe test` rejects it:

```text
Context refs      ❌ 1 invalid/unordered reference
                  ❌ Step "send-fact" reads output of "fetch-fact" but does not depend on it. Add "fetch-fact" to its dependsOn (directly or via another step).
```

`cognipipe run` starts both steps at once, and `send-fact` fails. The reported code is
`STEP_EXECUTION_FAILED`, and its message carries the interpolation failure. Your `runId` will
differ.

```text
❌ [STEP_EXECUTION_FAILED] Step "send-fact" failed: Context interpolation failed: "{{ steps.fetch-fact.output.body.fact }}" — key "steps" is not in the context or resolved to null. Ensure the referenced step ran before this one. Check the step's config and the node's documentation.
   Details: {
  "runId": "e214154b-9aaf-450f-bf0a-6cbb41463a27",
  "stepName": "send-fact",
  "uses": "@cognipipe/node-http"
}
```

### The `trigger` key

Code that embeds the engine can seed the context with `executor.run(config, initial)`. Seeded keys
are read the same way as step results. `WorkflowScheduler` seeds `trigger` with `type`, `cron` and
`scheduledAt` on every scheduled run:

```yaml title="workflow.yaml"
name: seeded-run
version: '1.0.0'
steps:
  - name: echo-trigger
    uses: '@cognipipe/node-http'
    config:
      url: 'https://postman-echo.com/post'
      method: POST
      headers:
        Content-Type: 'text/plain'
      body: 'triggered at: {{ trigger.scheduledAt }}'
```

`cognipipe test` accepts this file, but `cognipipe run` seeds nothing, so running it from the CLI
fails with an interpolation error.

## Workflow outputs

`outputs` names what a run returns, so a caller does not need to know the step structure:

```yaml title="workflow.yaml"
name: share-a-fact
version: '1.0.0'
steps:
  - name: fetch-fact
    uses: '@cognipipe/node-http'
    config:
      url: 'https://catfact.ninja/fact'
      method: GET

outputs:
  fact:
    from: steps.fetch-fact.output.body.fact
    default: 'no fact'
    description: The cat fact that was fetched.
```

- `from` is a plain path, **not** a `{{ }}` expression.
- An output name starts with a letter or underscore, followed by letters, digits, hyphens or
  underscores.
- A path that starts with `steps.` must name a step in the file.
- Values keep their type: a number stays a number.
- Outputs are printed to the terminal and CI logs, so do not declare secrets.
- `default` applies only when the value is missing or `null`. Without one, the run fails with
  `WORKFLOW_OUTPUT_FAILED` after the steps have already run.

`cognipipe run` prints the outputs, and `--output-file result.json` also saves them
(your fact will differ):

```text
✅ Workflow "share-a-fact" completed — 1 step(s).
Outputs:
{
  "fact": "Cats sleep for most of the day."
}
```

## Failure handling

By default a failing step fails the workflow with `STEP_EXECUTION_FAILED`, keeping the original
error as `cause`. Steps already running are allowed to finish. No new step starts.

With `continueOnError: true`, the error is recorded in the run's `stepErrors`, **no result is
stored** for that step, and its dependents still run. The one exception is a failure in a node's
`afterExecute()`, which happens after the result has been stored. A dependent that reads a missing
output fails. Here the host in `lookup` does not exist:

```yaml title="workflow.yaml"
name: tolerate-failure
version: '1.0.0'
steps:
  - name: lookup
    uses: '@cognipipe/node-http'
    continueOnError: true
    config:
      url: 'https://unreachable.invalid/'

  - name: use-lookup
    uses: '@cognipipe/node-http'
    dependsOn: ['lookup']
    config:
      url: 'https://postman-echo.com/post'
      method: POST
      headers:
        Content-Type: 'text/plain'
      body: '{{ steps.lookup.output.body }}'
```

`cognipipe test` passes, because the graph is valid. `cognipipe run` prints (your `runId` will
differ):

```text
❌ [STEP_EXECUTION_FAILED] Step "use-lookup" failed: Context interpolation failed: "{{ steps.lookup.output.body }}" — key "steps" is not in the context or resolved to null. Ensure the referenced step ran before this one. Check the step's config and the node's documentation.
   Details: {
  "runId": "7da4f14b-9b64-43b4-8f31-a8febd5b9223",
  "stepName": "use-lookup",
  "uses": "@cognipipe/node-http"
}
```

The error names the step that could not read the value. When the run fails like this,
`cognipipe run` does not print why `lookup` itself failed, so look upstream when a step with
`continueOnError` is involved.

Some failures are never skipped by `continueOnError`:

| Code                        | When it happens                                                  |
| --------------------------- | ---------------------------------------------------------------- |
| `NODE_NOT_REGISTERED`       | A step's `uses` is not registered. Checked before any step runs. |
| `CIRCULAR_DEPENDENCY`       | The `dependsOn` graph has a cycle. Checked before any step runs. |
| `NODE_INSTANTIATION_FAILED` | The node's constructor threw when its step was about to start.   |

## Retries

| Field              | Type                      | Required | Default  | Meaning                                                         |
| ------------------ | ------------------------- | -------- | -------- | --------------------------------------------------------------- |
| `attempts`         | integer                   | yes      | none     | Total attempts, including the first. 1 to 10.                   |
| `delayMs`          | integer                   | yes      | none     | Delay before the first retry, in milliseconds. 0 or up.         |
| `backoff`          | `linear` or `exponential` | no       | `linear` | `linear` keeps the delay constant. `exponential` doubles it.    |
| `onUnknownOutcome` | `retry` or `stop`         | no       | `retry`  | `stop` ends retries when the error says the outcome is unknown. |

With `attempts: 3`, `delayMs: 1000` and `backoff: exponential`, the engine waits 1000 ms and then
2000 ms. With `linear`, both waits are 1000 ms. No single wait is longer than 2147483647 ms (about
24.8 days), the longest a Node.js timer can hold.

`onUnknownOutcome: stop` relies on the node. It acts only when the thrown error has
`context.outcomeUnknown: true`. The HTTP node sets that for a failed write. A custom node has to set
it whenever a write may already have happened, or the write is retried. See
[Errors](./nodes.md#errors). A `CogniPipeError` with `context.retryable: false` is never retried.

Only `execute()` is retried. Interpolation and `beforeExecute()` run once. The number of retries
used is stored as `retryCount` with the step's result.

:::warning

The HTTP node does not fail because of a 404 or 500 status: the step succeeds, so `retry` does
nothing for it. Retries cover thrown errors, such as timeouts, network failures, and a response of
any status that says it is JSON but cannot be parsed. A write such as a POST
can reach the server and still throw, so consider `onUnknownOutcome: stop` for writes.

:::

## Observing a run

When you embed the engine, `executor.on(...)` reports progress: `step:start` fires once when a step
begins, `step:complete` when it succeeds, and `step:error` when it fails, after any retries. Each
event carries the `runId`. A step whose node cannot be constructed emits no event. A listener that throws never changes the run, and `on()` returns a
function that unsubscribes.

```ts
import { WorkflowExecutor, type NodeRegistry } from '@cognipipe/core';
import type { WorkflowConfig } from '@cognipipe/types';

export async function runWithProgress(
  registry: NodeRegistry,
  config: WorkflowConfig,
): Promise<void> {
  const executor = new WorkflowExecutor(registry);

  executor.on('step:start', event => console.log(`${event.stepName} started`));
  executor.on('step:complete', event => console.log(`${event.stepName}: ${event.durationMs}ms`));
  executor.on('step:error', event => console.log(`${event.stepName}: ${event.error.message}`));

  await executor.run(config);
}
```

## Next steps

- [Nodes](./nodes.md): what a node is, its lifecycle, and how to write one.
- [Getting Started](../getting-started.md): install the CLI and run your first workflow.
