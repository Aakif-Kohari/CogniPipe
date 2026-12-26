---
title: Nodes
sidebar_position: 2
---

A **node** is the unit of work in a workflow: each step runs exactly one. This page explains how
nodes behave, both for people who write workflows and for people who plan to write a node. If you
have not run a workflow yet, start with [Getting Started](../getting-started.md).

## What a node is

A node is a TypeScript class that does two things:

- extends
  [`BaseNode`](https://github.com/Aakif-Kohari/CogniPipe/blob/main/packages/sdk/src/BaseNode.ts),
  which requires an `execute()` method and allows two optional lifecycle hooks;
- carries the
  [`@CogniNode({ type, version })`](https://github.com/Aakif-Kohari/CogniPipe/blob/main/packages/sdk/src/decorators/CogniNode.ts)
  decorator, which records that metadata on the class.

`type` is the node's identity, and a step's `uses` field holds it. For `cognipipe run` to find the
node, `type` must equal the name the package is imported by, which is normally the npm package
name. `version` is strict semver: three numbers such as `1.0.0`, with no `v` prefix and
no pre-release suffix. An empty `type` or a malformed `version` throws `NODE_INSTANTIATION_FAILED`
as soon as the class is loaded.

This is a complete node:

```ts title="src/GreetNode.ts"
import { BaseNode, CogniNode } from '@cognipipe/sdk';
import type { IExecutionContext, NodeConfig, NodeOutput } from '@cognipipe/types';

/** Returns a fixed greeting. */
@CogniNode({ type: '@cognipipe/node-greet', version: '1.0.0' })
export class GreetNode extends BaseNode {
  async execute(_config: NodeConfig, _ctx: IExecutionContext): Promise<NodeOutput> {
    return { message: 'Hello, world!' };
  }
}
```

## How a step finds its node

The engine looks nodes up in a
[`NodeRegistry`](https://github.com/Aakif-Kohari/CogniPipe/blob/main/packages/core/src/engine/NodeRegistry.ts),
a map from type string to class. Before any step runs, it checks that every step's `uses` is in the
map, so a typo in the last step cannot leave earlier steps half done.

[`cognipipe run`](https://github.com/Aakif-Kohari/CogniPipe/blob/main/apps/cli/src/commands/run.ts)
fills the map for you. For each name in `uses`, it imports that package and registers the exported
class whose `cogniNodeMeta.type` equals the name.

When that goes wrong, the run stops with `NODE_NOT_REGISTERED`. The usual causes are:

- the package is not installed in the same project as the CLI;
- the package cannot be imported, for example because it throws while loading (the CLI prints a
  `Could not import` warning with the original error);
- no exported class has a `type` equal to the package name;
- more than one export matches, such as two classes with the same `type`. The CLI does not guess,
  so it registers none of them. Exporting one class under two names counts as two matches.

If you embed the engine and call `registry.register()` yourself, registering a type twice is not an
error: the last class wins.

## Config

`execute()` receives the step's `config:` block as a `NodeConfig`, a plain object. It is never
`undefined` (a step without `config:` gets `{}`), and its `{{ }}` expressions are already resolved,
including those in nested objects and arrays. A resolved expression is always a **string**, so use
something like `z.coerce.number()` for a numeric field that may be interpolated.

Validate the object with
[`defineConfig()`](https://github.com/Aakif-Kohari/CogniPipe/blob/main/packages/sdk/src/defineConfig.ts)
and a [Zod](https://zod.dev) schema. `parse()` applies defaults and returns typed values. On bad
input it throws `NODE_CONFIG_INVALID` and names the first invalid field. Here is the same node with
a defaulted string and a defaulted enum:

```ts title="src/ConfigurableGreetNode.ts"
import { BaseNode, CogniNode, defineConfig } from '@cognipipe/sdk';
import type { IExecutionContext, NodeConfig, NodeOutput } from '@cognipipe/types';
import { z } from 'zod';

const GreetConfig = defineConfig(
  z.object({
    name: z.string().default('world'),
    style: z.enum(['formal', 'casual'], 'style must be formal or casual').default('casual'),
  }),
);

/** Greets `name` in the chosen `style`. */
@CogniNode({ type: '@cognipipe/node-greet', version: '1.0.0' })
export class ConfigurableGreetNode extends BaseNode {
  async execute(config: NodeConfig, _ctx: IExecutionContext): Promise<NodeOutput> {
    const { name, style } = GreetConfig.parse(config);
    return { message: style === 'formal' ? `Good day, ${name}.` : `Hey ${name}!` };
  }
}
```

Running it with `style: loud` fails with this error:

```text
NODE_CONFIG_INVALID: Node config validation failed at "style": style must be formal or casual.
context: {"path":"style","received":"loud"}
```

Inside a workflow, the engine wraps it: `cognipipe run` reports `STEP_EXECUTION_FAILED` with the
step name and the message text. The original code and `context` are on the error's `cause`, which
the CLI does not print.

:::note

Never put a secret in `config`. By convention, config holds the **name** of an environment
variable, such as `apiKeyEnv: OPENAI_API_KEY`, `tokenEnv: SLACK_BOT_TOKEN` or
`webhookUrlEnv: DISCORD_WEBHOOK_URL`, and the node reads the value from `process.env`.

The HTTP node is the exception: it has no option that reads an environment variable. To send a
token with it, take the value from an earlier step's output, as its
[README](https://github.com/Aakif-Kohari/CogniPipe/tree/main/nodes/node-http#readme) shows.

:::

## Output

`execute()` returns a `NodeOutput`, a plain object whose keys each node defines. The engine stores
it under `steps.<name>.output`, where later steps read it with `{{ steps.<name>.output.<key> }}`. A
step that reads another step's output must depend on that step, either directly in `dependsOn` or
through a chain of dependencies.

Interpolation produces text. Numbers, booleans and strings go through `String()`, objects and
arrays become JSON, and a missing or `null` value is an error. So return the values that people
will reuse as top-level or shallow scalar fields, or as ready-formatted text. For example, the
GitHub node's `list-issues` action returns an `issues` array and also a `text` summary that fits
straight into a prompt.

A workflow can also name values to return in its top-level `outputs:` block. Those are not turned
into text: a number stays a number and an object stays an object.

AI nodes return
[`content` and `aiMeta`](https://github.com/Aakif-Kohari/CogniPipe/blob/main/packages/types/src/ai-node.types.ts).
`content` is the model's text, and `aiMeta` records token counts, latency, the model used and
similar run details. Embedding results have no `content`; the vector is in its own field.

## Lifecycle

Each step gets a fresh node instance. After resolving the config, the engine calls:

1. `beforeExecute(config, ctx)`, if defined: once, before the first attempt. If it throws, the step
   fails without calling `execute()` and without retrying.
2. `execute(config, ctx)`: the only method that is retried, according to the step's `retry:` block.
   Without one there is a single attempt. A thrown `NODE_CONFIG_INVALID` is retried too.
3. `afterExecute(output, ctx)`, if defined: only after `execute()` succeeds and the output is
   stored. If it throws, the step fails, but the output stays stored.

Two things stop retries early: an error whose `context` has `retryable: false`, and
`onUnknownOutcome: stop` in the step's `retry:` block when a write may already have happened.

`ctx` is the execution context. Nodes mainly use three of its methods:

| Method                  | Result                                                            |
| ----------------------- | ----------------------------------------------------------------- |
| `ctx.get(key)`          | The stored value, or `undefined`. Step results are under `steps`. |
| `ctx.has(key)`          | Whether the key exists.                                           |
| `ctx.interpolate(text)` | `text` with every `{{ }}` resolved, or an error if one cannot be. |

## Errors

Throw `CogniPipeError` from `@cognipipe/core` with a code from `COGNIPIPE_ERROR_CODES`:

| Situation                                                              | Code                    |
| ---------------------------------------------------------------------- | ----------------------- |
| The config is wrong. Check this before any external call.              | `NODE_CONFIG_INVALID`   |
| The work failed at run time: a network error, timeout or bad response. | `STEP_EXECUTION_FAILED` |

If a write (such as a POST or a sent message) fails and you cannot know whether it happened, also
set `[OUTCOME_UNKNOWN_CONTEXT_KEY]: true` in the error's `context`. Both that key and
`isOutcomeUnknown()` come from `@cognipipe/sdk`. The CLI then warns people to check before running
the workflow again.

`defineConfig()` already uses the first code. Say in each message what failed and how to fix it,
because the CLI prints it. When a step fails and `continueOnError` is not set, the engine wraps
whatever was thrown in `STEP_EXECUTION_FAILED` and keeps the original as `cause`. Before you echo
external text in an error, follow the
[redaction rules](https://github.com/Aakif-Kohari/CogniPipe/blob/main/CONTRIBUTING.md#error-redaction--credential-safety).

## Node catalog

The packages in `nodes/` as of 26 December 2026. "Private" means implemented in the repository but
not published to npm.

| Package                                                                                                        | Status            | Actions or purpose                                                       |
| -------------------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------ |
| [`@cognipipe/node-anthropic`](https://github.com/Aakif-Kohari/CogniPipe/tree/main/nodes/node-anthropic#readme) | Private           | Anthropic Claude messages                                                |
| [`@cognipipe/node-discord`](https://github.com/Aakif-Kohari/CogniPipe/tree/main/nodes/node-discord#readme)     | Private           | Discord webhook messages and embeds                                      |
| [`@cognipipe/node-github`](https://github.com/Aakif-Kohari/CogniPipe/tree/main/nodes/node-github#readme)       | Private           | `list-issues`, `get-pr`, `create-comment`, `create-issue`, `close-issue` |
| [`@cognipipe/node-http`](https://github.com/Aakif-Kohari/CogniPipe/tree/main/nodes/node-http#readme)           | Published (0.2.4) | HTTP requests: GET, POST, PUT, PATCH, DELETE                             |
| [`@cognipipe/node-openai`](https://github.com/Aakif-Kohari/CogniPipe/tree/main/nodes/node-openai#readme)       | Private           | OpenAI chat completions and embeddings (see below)                       |
| [`@cognipipe/node-slack`](https://github.com/Aakif-Kohari/CogniPipe/tree/main/nodes/node-slack#readme)         | Private           | `postMessage`, `postToThread`                                            |
| [`@cognipipe/node-transform`](https://github.com/Aakif-Kohari/CogniPipe/tree/main/nodes/node-transform#readme) | Private           | `pick`, `parseCsv`, `template`                                           |

`node-openai` has a second node for embeddings. A step reaches it with
`uses: '@cognipipe/node-openai/embedding'`. Each package README documents its config and output.

## Testing a node

[`@cognipipe/testing`](https://github.com/Aakif-Kohari/CogniPipe/blob/main/packages/testing/README.md)
runs one node without the engine. `NodeTestRunner` calls the same lifecycle methods in the same
order, makes a single attempt, and reports node failures in its result instead of rejecting. It
resolves `{{ }}` in the config, as the engine does. The context it passes to the node is a
`MockContext`, which you can seed with earlier step results; unlike the engine, it does not add the
node's own output before `afterExecute()`. The package
is private to the CogniPipe repository, so add `"@cognipipe/testing": "workspace:*"` to your
node's `devDependencies`.

```ts title="__tests__/GreetNode.test.ts"
import { NodeTestRunner } from '@cognipipe/testing';
import { GreetNode } from '../src/GreetNode';

it('greets the world', async () => {
  const result = await new NodeTestRunner(GreetNode).run({});

  if (!result.ok) throw result.error;
  expect(result.output).toEqual({ message: 'Hello, world!' });
});
```
