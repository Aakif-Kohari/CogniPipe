---
title: Getting Started
sidebar_position: 1
slug: /
---

CogniPipe runs workflows that you describe in YAML. Each step in a workflow uses a **node**: an npm
package that does one job, such as making an HTTP request. This page takes you from an empty folder
to a two-step workflow.

## Prerequisites

You need [Node.js](https://nodejs.org) **22.14 or later**. npm comes with it.

```bash
node --version
```

## Install

Create a project and install the CLI together with the HTTP node:

```bash
mkdir my-pipeline && cd my-pipeline
npm init -y
npm install cognipipe @cognipipe/node-http
```

:::note

Install both in the same project. The CLI currently loads node packages from its own installation,
so a globally installed `cognipipe` cannot see a node that you installed inside a project.

:::

## Your first workflow

Create a file named `workflow.yaml` in the project folder:

```yaml title="workflow.yaml"
name: hello-world
version: '1.0.0'
steps:
  - name: fetch-fact
    uses: '@cognipipe/node-http'
    config:
      url: 'https://catfact.ninja/fact'
      method: GET
```

Line by line:

| Line                                | What it means                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `name: hello-world`                 | The name of the workflow. The CLI prints it in its reports.                                                                    |
| `version: '1.0.0'`                  | The version of _your workflow_, written as three numbers (`x.y.z`).                                                            |
| `steps:`                            | The list of steps. A workflow needs at least one.                                                                              |
| `- name: fetch-fact`                | A unique name for the step. Start with a lowercase letter, then use lowercase letters, numbers, hyphens or underscores.        |
| `uses: '@cognipipe/node-http'`      | The node package that runs this step.                                                                                          |
| `config:`                           | The settings handed to that node. Each node defines its own.                                                                   |
| `url: 'https://catfact.ninja/fact'` | HTTP node setting: the address to call. This is a free public API that returns a random cat fact.                              |
| `method: GET`                       | HTTP node setting: the request method. `GET` is the default; `POST`, `PUT`, `PATCH` and `DELETE` are the other allowed values. |

## Validate it

`cognipipe test` checks the workflow **without running any step**:

```bash
npx cognipipe test workflow.yaml
```

```text
Validating workflow: hello-world (1.0.0)
Structure         ✅ Valid
dependsOn refs    ✅ No dependsOn references to check
Circular deps     ✅ No cycles detected
Context refs      ✅ All step-output references ordered by dependsOn
Node availability ✅ @cognipipe/node-http (found)
Execution order:
  1. fetch-fact (@cognipipe/node-http)
Result: All checks passed — workflow is ready to run.
```

## Run it

```bash
npx cognipipe run workflow.yaml
```

```text
✅ Workflow "hello-world" completed — 1 step(s).
```

By default `run` reports only the outcome. Add `--verbose` to print what every step returned:

```bash
npx cognipipe run workflow.yaml --verbose
```

The response headers are shortened here, and your cat fact and timings will differ:

```text
✅ fetch-fact: {
  "output": {
    "status": 200,
    "statusText": "OK",
    "ok": true,
    "headers": { "…": "trimmed" },
    "body": {
      "fact": "A commemorative tower was built in Scotland for a cat named Towser, who caught nearly 30,000 mice in her lifetime.",
      "length": 114
    }
  },
  "completedAt": "2026-12-17T09:00:48.110Z",
  "durationMs": 454,
  "retryCount": 0
}
✅ Workflow "hello-world" completed — 1 step(s).
```

:::tip

An HTTP error status such as 404 or 500 does not fail the step. The node returns the response, so
check `output.status` or `output.ok` when it matters.

:::

## Read the result

Every step's result is stored under `steps.<step-name>`. What the node returned is under `output`,
so the cat fact lives at:

```text
steps.fetch-fact.output.body.fact
```

| Part         | Points to                                                                     |
| ------------ | ----------------------------------------------------------------------------- |
| `steps`      | The results of the steps that have finished.                                  |
| `fetch-fact` | The step with that `name`.                                                    |
| `output`     | What the node returned. For the HTTP node: `status`, `ok`, `headers`, `body`… |
| `body`       | The response body. It is parsed when the response says that it is JSON.       |
| `fact`       | One field of that JSON.                                                       |

To use a value in a later step, wrap its path in double braces:
`{{ steps.fetch-fact.output.body.fact }}`.

## Chaining steps

Replace the contents of `workflow.yaml` with the version below. The new `send-fact` step posts the
cat fact to [Postman Echo](https://postman-echo.com), a public service that sends your request back
to you.

```yaml title="workflow.yaml"
name: hello-world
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
    config:
      url: 'https://postman-echo.com/post'
      method: POST
      headers:
        Content-Type: 'text/plain'
      body: '{{ steps.fetch-fact.output.body.fact }}'
```

`dependsOn` makes `send-fact` wait for `fetch-fact`.

:::warning

Steps without `dependsOn` run **in parallel**, whatever order you write them in. A step that reads
another step's output must list that step in `dependsOn`.

:::

Validate it again:

```bash
npx cognipipe test workflow.yaml
```

```text
Validating workflow: hello-world (1.0.0)
Structure         ✅ Valid
dependsOn refs    ✅ All 1 reference resolves
Circular deps     ✅ No cycles detected
Context refs      ✅ All step-output references ordered by dependsOn
Node availability ✅ @cognipipe/node-http (found)
                  ✅ @cognipipe/node-http (found)
Execution order:
  1. fetch-fact (@cognipipe/node-http)
  2. send-fact  (@cognipipe/node-http)
Result: All checks passed — workflow is ready to run.
```

Then run it:

```bash
npx cognipipe run workflow.yaml
```

```text
✅ Workflow "hello-world" completed — 2 step(s).
```

Run it with `--verbose` and look at `body.data` in the result of `send-fact`: it holds the cat fact
that the first step fetched.

A value in `{{ }}` is inserted as plain text and is not escaped. That is why this example sends
`text/plain`: a quotation mark inside the value would break a JSON body that you built by hand.

## Return results with `outputs`

Add an `outputs` block to the end of the workflow to name what a run returns:

```yaml
outputs:
  fact:
    from: steps.fetch-fact.output.body.fact
    default: 'unknown'
```

`from` is a plain path, so do not wrap it in `{{ }}`. `default` is used when the path is missing or
`null`. Without a `default`, a missing value fails the run after all steps have finished.
`cognipipe run` prints the outputs, and `--output-file result.json` also saves them.

## Troubleshooting

### `NODE_NOT_REGISTERED`

```text
⚠️  Could not import "@cognipipe/node-http": Cannot find package '@cognipipe/node-http' imported from /path/to/project/node_modules/cognipipe/dist/commands/run.js
❌ [NODE_NOT_REGISTERED] Step "fetch-fact" uses "@cognipipe/node-http", which is not registered in the NodeRegistry. Using the CLI? Install the package in the same project as cognipipe. Embedding the engine? Register it with registry.register('@cognipipe/node-http', YourNodeClass) before running the workflow.
   Details: {
  "stepName": "fetch-fact",
  "uses": "@cognipipe/node-http"
}
```

The node package is not installed next to the CLI (your path in the warning will differ). Install
the package in the same project as `cognipipe`:

```bash
npm install @cognipipe/node-http
```

`cognipipe test` reports the same problem before you run anything, in the `Node availability` row:

```text
Node availability ❌ @cognipipe/node-http (not installed — install @cognipipe/node-http in the same project as cognipipe)
```

### `Context interpolation failed`

```text
❌ [STEP_EXECUTION_FAILED] Step "send-fact" failed: Context interpolation failed: "{{ steps.fetch-fact.output.body.fact }}" — key "steps" is not in the context or resolved to null. Ensure the referenced step ran before this one. Check the step's config and the node's documentation.
   Details: {
  "runId": "e214154b-9aaf-450f-bf0a-6cbb41463a27",
  "stepName": "send-fact",
  "uses": "@cognipipe/node-http"
}
```

This is the output after removing `dependsOn` from `send-fact`: it started before `fetch-fact` had
finished. Your `runId` will differ.

`cognipipe test` catches this before you run anything:

```text
Context refs      ❌ 1 invalid/unordered reference
                  ❌ Step "send-fact" reads output of "fetch-fact" but does not depend on it. Add "fetch-fact" to its dependsOn (directly or via another step).
```

The check covers `{{ steps.* }}` interpolation tokens only. Bare path fields that a node interprets
itself — such as node-transform's `inputPath` — are not validated, so keep listing every step you
read from in `dependsOn`.

## Next steps

- [HTTP node reference](https://github.com/Aakif-Kohari/CogniPipe/tree/main/nodes/node-http#readme):
  headers, request bodies, timeouts and the output shape.
- [CLI reference](https://github.com/Aakif-Kohari/CogniPipe/tree/main/apps/cli#readme): the `test`
  and `run` commands.
- [Build your own node](https://github.com/Aakif-Kohari/CogniPipe/blob/main/CONTRIBUTING.md#building-a-new-node).
