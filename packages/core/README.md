# @cognipipe/core

The workflow engine behind [CogniPipe](https://github.com/Aakif-Kohari/CogniPipe): parse a workflow file, validate it, and execute its steps through registered nodes.

Requires Node.js >= 22.14. Ships ESM and CommonJS builds.

## Install

```bash
npm install @cognipipe/core @cognipipe/node-http
# or: pnpm add @cognipipe/core @cognipipe/node-http
```

## Quick start

```ts
import { WorkflowParser, WorkflowValidator, NodeRegistry, WorkflowExecutor } from '@cognipipe/core';
import { HttpNode } from '@cognipipe/node-http';

const registry = new NodeRegistry();
registry.register('@cognipipe/node-http', HttpNode);

const raw = await new WorkflowParser().parseFile('./workflow.yaml'); // .yaml, .yml or .json
const config = new WorkflowValidator().validate(raw); // throws CogniPipeError if invalid

const { context, stepErrors } = await new WorkflowExecutor(registry).run(config);
console.log(context.get('steps')); // { [stepName]: { output, completedAt, durationMs, retryCount } }
```

```yaml
# workflow.yaml
name: fetch-and-report
version: '1.0.0'
steps:
  - name: fetch-data
    uses: '@cognipipe/node-http'
    config:
      url: 'https://catfact.ninja/fact'

  - name: report
    uses: '@cognipipe/node-http'
    dependsOn: ['fetch-data'] # required to read fetch-data's output
    config:
      url: 'https://example.com/hook'
      method: POST
      body: '{{ steps.fetch-data.output.body }}'
```

## How execution works

- Every step's `uses` must be registered **before** anything runs; a typo never leaves earlier steps half-applied.
- Cycles in `dependsOn` are rejected up front (`CIRCULAR_DEPENDENCY`).
- Steps run as a DAG: a step with no unmet `dependsOn` starts immediately, **concurrently** with other ready steps. A step that reads another step's output with `{{ steps.<name>.output.<path> }}` must list that step in `dependsOn`.
- `continueOnError: true` records the failure in `stepErrors` and keeps going. Other failures throw `STEP_EXECUTION_FAILED`.
- `retry: { attempts, delayMs, backoff }` runs a step's `execute()` up to `attempts` times in total, including the first (`linear` keeps the delay constant, `exponential` doubles it).
- `getWorkflowJsonSchema()` returns the JSON Schema for `workflow.yaml`, also published as `@cognipipe/core/workflow.schema.json`, for editor autocomplete via the YAML language server.
- `{{ ... }}` expressions in a step's `config` are resolved before the node runs. Objects and arrays are inserted as JSON.
- `outputs:` names the results of a run. Each `from` path is read after every step has finished and returned raw on `result.outputs`. A missing or `null` value uses `default`, otherwise `run()` rejects with `WORKFLOW_OUTPUT_FAILED`.

## API

| Export                                                          | Purpose                                              |
| --------------------------------------------------------------- | ---------------------------------------------------- |
| `WorkflowParser`                                                | `parseFile`, `parseYAML`, `parseJSON` → `unknown`    |
| `WorkflowValidator`                                             | `validate(raw)` → typed `WorkflowConfig`             |
| `NodeRegistry`                                                  | `register`, `get`, `has`, `instantiate`, `listTypes` |
| `WorkflowExecutor`                                              | `run(config, initial?)` → `ExecutionResult`          |
| `resolveContextPath`                                            | Reads a context path without stringifying it         |
| `ExecutionContext`                                              | Immutable key/value store with `interpolate()`       |
| `resolveTemplate`, `resolveDotPath`                             | Interpolation utilities                              |
| `detectCycles`                                                  | Cycle detection for `dependsOn` graphs               |
| `WorkflowConfigSchema`, `StepConfigSchema`, `RetryConfigSchema` | Zod schemas                                          |
| `CogniPipeError`, `isCogniPipeError`, `COGNIPIPE_ERROR_CODES`   | Error handling                                       |

## Errors

Every error is a `CogniPipeError` with a machine-readable `code` and optional `context`:

```ts
import { isCogniPipeError } from '@cognipipe/core';

try {
  await executor.run(config);
} catch (err) {
  if (isCogniPipeError(err)) console.error(`[${err.code}] ${err.message}`, err.context);
  else throw err;
}
```

Codes: `WORKFLOW_VALIDATION_ERROR`, `WORKFLOW_PARSE_ERROR`, `STEP_NOT_FOUND`, `NODE_NOT_REGISTERED`, `STEP_EXECUTION_FAILED`, `WORKFLOW_OUTPUT_FAILED`, `SCHEDULE_INVALID`, `CIRCULAR_DEPENDENCY`, `INTERPOLATION_ERROR`, `CONTEXT_KEY_NOT_FOUND`, `NODE_INSTANTIATION_FAILED`, `NODE_CONFIG_INVALID`.

## Related packages

[`@cognipipe/types`](https://www.npmjs.com/package/@cognipipe/types) · [`@cognipipe/sdk`](https://www.npmjs.com/package/@cognipipe/sdk) · [`cognipipe`](https://www.npmjs.com/package/cognipipe) (CLI)

## License

MIT © [Aakif Kohari](https://github.com/Aakif-Kohari)
