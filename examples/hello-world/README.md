# Hello World — CogniPipe Example

A minimal two-step workflow that demonstrates the core CogniPipe `workflow.yaml`
syntax: sequential steps wired together with `dependsOn`, where a later step
reads an earlier step's output from the shared context.

## What this workflow does

The workflow fetches a random cat fact from the public `catfact.ninja` API in an
HTTP step, then passes the response body into a transform step that picks just
the `fact` and `length` fields. It is the smallest example that exercises the core
building blocks a real CogniPipe pipeline relies on — a `name`/`version` header,
two steps connected by `dependsOn`, and an `inputPath` of the form
`steps.<step-name>.output.<path>` that reads one step's output from the next.
The transform step uses `inputPath` rather than a `{{ }}` expression because
`{{ }}` values reach a node as text, while `inputPath` hands the node the live
response body — see the
[node-transform README](../../nodes/node-transform/README.md#why-inputpath--datapath-and-why-path).

## Editor autocomplete

The first lines of `workflow.yaml` carry a schema hint for the YAML language
server (VS Code's
[Red Hat YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml)
and other editors that speak it):

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/Aakif-Kohari/CogniPipe/main/packages/core/schema/workflow.schema.json
```

With the extension installed, opening the file gives you autocomplete for workflow
and step keys, hover documentation for every field, and red squiggles for
structural mistakes (a missing `version`, an uppercase step name, a
`retry.attempts` above 10) before you run `cognipipe test`. The schema is generated
from the same Zod schema the engine validates with, and a test fails if the committed
file ever differs from it, so its structural rules follow the engine's.

Copy that comment line to the top of your own workflow files. `@cognipipe/core`
also ships the schema as `@cognipipe/core/workflow.schema.json`, and
`getWorkflowJsonSchema()` returns it programmatically.

Some things the editor will not flag:

- Rules that span steps, such as unique step names and every `dependsOn` entry naming an
  existing step. They cannot be expressed in JSON Schema; the engine reports them when you
  run the workflow or `cognipipe test`.
- Unknown keys (for example a misspelled `continueOnerror`), because the engine ignores
  them.

The schema URL above follows `main`. To match the `@cognipipe/core` version you have
installed, point the comment at the copy shipped in the package instead, for example
`https://unpkg.com/@cognipipe/core@<version>/schema/workflow.schema.json`, using a
version that includes it.

## How to run

> ⚠️ **This workflow cannot run end-to-end yet because `@cognipipe/node-transform`
> is not published to npm.** `@cognipipe/node-http` **is** published (`0.2.0`).
> Install `cognipipe` and `@cognipipe/node-http` together in one project (see the
> [Getting Started guide](../../apps/docs/docs/getting-started.md)), copy
> `workflow.yaml` there, and `cognipipe test` will show ✅ for `node-http` and ❌ for
> `node-transform`. `cognipipe run` reports `NODE_NOT_REGISTERED` for the transform
> step **before any step executes** — the executor validates every `uses` upfront.
> Once `node-transform` is published, this workflow runs with zero changes.

The `cognipipe test <workflow-file>` command validates a workflow and previews
its execution order **without executing any nodes**. From the repo root, after
building the CLI:

```bash
pnpm turbo build --filter=cognipipe
node apps/cli/dist/index.js test examples/hello-world/workflow.yaml
```

`pnpm turbo build --filter=cognipipe` builds the CLI **and** its workspace
dependencies (`@cognipipe/core`, `@cognipipe/types`) in the right order. Using
`pnpm --filter cognipipe build` alone runs only the CLI's `tsc` and fails on a
fresh checkout because the dependency `.d.ts` files are not built yet.

`cognipipe test` also checks whether each `uses` package resolves from the CLI's
installation. In a project where `cognipipe` and `@cognipipe/node-http` are installed
together, `node-http` shows ✅ and only `node-transform` shows ❌. (Running the CLI
directly from this repo's `apps/cli/dist` still shows ❌ for both, because neither
node is a dependency of the CLI package inside this workspace — that reflects the
workspace resolution boundary, not node-http's publish status.)

For a guarantee that the YAML is structurally valid **today**, use the snippet
in [Validate the YAML now](#validate-the-yaml-now) below. It exercises the same
`WorkflowParser` + `WorkflowValidator` that the engine uses, with no dependency
on node packages.

## Validate the YAML now

`WorkflowParser` and `WorkflowValidator` are both merged in `@cognipipe/core`,
so you can validate this workflow against `WorkflowConfigSchema` right now.
Build core once, save the snippet below as `validate.mjs` next to
`workflow.yaml`, and run it:

```bash
pnpm turbo build --filter=@cognipipe/core
node examples/hello-world/validate.mjs
```

```typescript
// validate.mjs — verification tool only, do not commit
import { WorkflowParser, WorkflowValidator } from '../../packages/core/dist/index.js';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const parser = new WorkflowParser();
const validator = new WorkflowValidator();

const raw = await parser.parseFile(resolve(__dirname, 'workflow.yaml'));
const config = validator.validate(raw);
console.log('Valid workflow:', config.name, '—', config.steps.length, 'steps');
```

On success you will see:

```
Valid workflow: hello-world — 2 steps
```

Delete `validate.mjs` before committing — it is a scratch file, not part of the
example.

## Nodes used

| Node         | Package                     | Status                                                                                                                                                                                                                                                                    |
| ------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP Request | `@cognipipe/node-http`      | Implemented — supports `GET`, `POST`, `PUT`, `DELETE`, and `PATCH` via Node.js 22's built-in `fetch`. See [`nodes/node-http/README.md`](../../nodes/node-http/README.md).                                                                                                 |
| Transform    | `@cognipipe/node-transform` | Implemented — `pick`, `parseCsv`, `template`, `jsonPath` and `regexExtract` operations. See [`nodes/node-transform/README.md`](../../nodes/node-transform/README.md). The package is still private and unpublished (`0.0.0`), so this workflow cannot run end to end yet. |

The `fetch-fact` step is fully specified against the implemented `node-http`
config (`url`, `method`), and the `log-result` step against the implemented
`node-transform` config (`operation`, `inputPath`, `fields`). `node-transform`
is still private and unpublished, so the workflow cannot run end to end until
it can be resolved from the CLI (see [How to run](#how-to-run)).
