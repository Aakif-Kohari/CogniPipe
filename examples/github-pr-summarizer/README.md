# GitHub PR Summarizer — CogniPipe Example

A three-step developer-workflow example: fetch a pull request, have Claude
summarize it for a reviewer, and post the summary back as a comment. It
exercises the core `workflow.yaml` syntax — a `name`/`version` header,
sequential steps wired together with `dependsOn`, a per-step `retry` policy, and
`{{ steps.<step-name>.output.<path> }}` context interpolation.

## What this workflow does

The workflow reads pull request `1` of `your-org/your-repo` with the GitHub
node's `get-pr` action, passes its title, head and base branch names, added and
deleted line counts and changed-file count into a Claude step that asks for a
three-bullet summary, and posts the reply on the pull request with the
`create-comment` action. GitHub models a pull request's conversation as issue
comments, which is why the last step takes the pull request's number as
`issueNumber`. It is the reference scenario for the authors of
`@cognipipe/node-github` and `@cognipipe/node-anthropic`.

Claude sees only that metadata, **not the diff or the description**, so treat
the comment as a short orientation note rather than a code review.

## Nodes used

| Node             | Package                     | Status                                                                                                                                                                               |
| ---------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GitHub           | `@cognipipe/node-github`    | Implemented (`GitHubNode`), but **not yet published to npm** — the package is still `"private": true`. See [`nodes/node-github/README.md`](../../nodes/node-github/README.md).       |
| Anthropic Claude | `@cognipipe/node-anthropic` | Implemented (`ClaudeNode`), but **not yet published to npm** — the package is still `"private": true`. See [`nodes/node-anthropic/README.md`](../../nodes/node-anthropic/README.md). |

Each step is written against its node's current config: `fetch-pr` uses
`action`, `repo` and `number`; `summarize` uses `model`, `apiKeyEnv`,
`maxTokens` and `prompt` and exposes the model's reply as `output.content`;
`post-summary` uses `action`, `repo`, `issueNumber` and `body`. Once both
packages are published and installed next to the CLI, set your repository and
pull request number and the workflow is intended to run.

`maxTokens: 4096` is far more than three bullets need on purpose. `claude-sonnet-5` thinks before
it answers, and the thinking counts toward the limit. You pay for the tokens used, not for the
limit. If a reply does reach it, the step fails and nothing is posted.

## Required environment variables

Both variables are already listed in the root [`.env.example`](../../.env.example).
The workflow never contains a secret value: `apiKeyEnv` holds a variable
**name**, and the GitHub steps use the default `tokenEnv`, `GITHUB_TOKEN`.

| Variable            | Used by                    | Description                                                             |
| ------------------- | -------------------------- | ----------------------------------------------------------------------- |
| `GITHUB_TOKEN`      | `fetch-pr`, `post-summary` | A GitHub token that can read the pull request and write comments on it. |
| `ANTHROPIC_API_KEY` | `summarize`                | Your Anthropic API key, used to authenticate the Messages API call.     |

The exact permission names depend on your token type. See the
[token scopes table](../../nodes/node-github/README.md#token-scopes) and GitHub's
docs for [getting a pull request](https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request)
and [creating an issue comment](https://docs.github.com/en/rest/issues/comments#create-an-issue-comment).

## How to validate it today

> ⚠️ **This workflow cannot be executed end-to-end yet.** Neither node package is
> published to npm or resolvable from the CLI's runtime context. Running
> `cognipipe run` on this file from a repo checkout stops with
> `NODE_NOT_REGISTERED` on the `fetch-pr` step, after a `Could not import` warning
> for each package. No step executes, so nothing is fetched, summarized or posted.

The `cognipipe test <workflow-file>` command validates a workflow and previews
its execution order **without executing any nodes**, so it needs no tokens. From
the repo root:

```bash
pnpm turbo build --filter=cognipipe
node apps/cli/dist/index.js test examples/github-pr-summarizer/workflow.yaml
```

Output:

```text
Validating workflow: github-pr-summarizer (1.0.0)
Structure         ✅ Valid
dependsOn refs    ✅ All 2 references resolve
Circular deps     ✅ No cycles detected
Context refs      ✅ All step-output references ordered by dependsOn
Node availability ❌ @cognipipe/node-github    (not installed — install @cognipipe/node-github in the same project as cognipipe)
                  ❌ @cognipipe/node-anthropic (not installed — install @cognipipe/node-anthropic in the same project as cognipipe)
                  ❌ @cognipipe/node-github    (not installed — install @cognipipe/node-github in the same project as cognipipe)
Execution order:
  1. fetch-pr     (@cognipipe/node-github)
  2. summarize    (@cognipipe/node-anthropic)
  3. post-summary (@cognipipe/node-github)
Result: 3 errors — workflow is not ready to run.
```

All structural checks pass and the execution order is
`fetch-pr → summarize → post-summary`. The three ❌ rows, and the non-zero exit
code that comes with them, are the package-resolution boundary described above,
**not** a broken workflow: `cognipipe test` checks whether each `uses` package
can be resolved from the CLI's context, and neither can be today.

### Validate the YAML now

For a check that does not depend on node packages at all, use the `validate.mjs`
scratch snippet from
[`examples/hello-world/README.md`](../hello-world/README.md#validate-the-yaml-now).
It resolves `workflow.yaml` relative to itself, so save it next to this
workflow's `workflow.yaml`, build core once, and run it:

```bash
pnpm turbo build --filter=@cognipipe/core
node examples/github-pr-summarizer/validate.mjs
```

On success you will see:

```text
Valid workflow: github-pr-summarizer — 3 steps
```

Delete `validate.mjs` before committing — it is a scratch file, not part of the
example.

## Interpolation gotchas

**Do not interpolate `pullRequest.body`.** GitHub returns `null` for an empty
description, and a `{{ }}` path that resolves to `null` fails the step with
`INTERPOLATION_ERROR` instead of producing an empty string. Adding the body to
the prompt would break the workflow on every pull request without a description.

**Reference a scalar leaf, not a whole object.** Strings, numbers and booleans
are converted with `String()`; an object or array is embedded as raw JSON text,
which is rarely what you want in a prompt or a comment:

```yaml
# Avoid: pastes the whole pull request object, description included, into the prompt
prompt: 'Summarize: {{ steps.fetch-pr.output.pullRequest }}'

# Prefer: reads exactly the field the prompt needs
prompt: 'Summarize: {{ steps.fetch-pr.output.pullRequest.title }}'
```

**`dependsOn` is what orders the steps.** The executor runs independent steps in
parallel, and writing `{{ steps.fetch-pr.output… }}` does **not** create a
dependency. Every step after the first therefore declares `dependsOn`, and
`cognipipe test` reports a step-output reference that is not ordered by it.

## Before you run it for real

- **The last step posts a real comment.** Point `repo` and the PR number at a
  repository you own.
- **`repo` and the PR number are repeated in two steps** (`number` in `fetch-pr`,
  `issueNumber` in `post-summary`) because workflow inputs don't exist yet.
  Change them together, or one pull request's summary lands on another.
- **The pull request is untrusted input.** Its author chooses the title and the
  head branch name, both of which reach the prompt, and the model's reply is
  posted without review.
- **Do not add `retry` to `post-summary`.** `create-comment` is not idempotent:
  if GitHub accepts the comment but the response is lost, a retry posts a second
  one. The retry on `summarize` posts nothing, though each attempt may use API
  credit.
