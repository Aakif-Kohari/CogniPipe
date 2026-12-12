# GitHub PR Summarizer — CogniPipe Example

A three-step developer workflow that fetches a pull request, asks Anthropic Claude
to write a concise reviewer summary, and posts that summary as a GitHub comment.
It is a reference configuration for the `@cognipipe/node-github` and
`@cognipipe/node-anthropic` packages.

## What this workflow does

1. **Fetches a pull request** with GitHub's `get-pr` action.
2. **Summarizes the change** with Claude, using the PR title, branch names,
   additions, deletions, and changed-file count.
3. **Posts the summary** as a comment on the same repository's pull request.

The steps are connected explicitly with `dependsOn`. The workflow deliberately
uses scalar fields from the GitHub output rather than interpolating the entire
`pullRequest` object or its optional body.

## Nodes used

| Node | Package | Status |
| --- | --- | --- |
| GitHub Pull Request | `@cognipipe/node-github` | Implemented, but **not yet published to npm**. The package is still private. See [node-github](../../nodes/node-github/README.md). |
| Claude Summary | `@cognipipe/node-anthropic` | Implemented, but **not yet published to npm**. The package is still private. See [node-anthropic](../../nodes/node-anthropic/README.md). |

Both node implementations exist in this repository. This example documents
their intended workflow configuration; it does not imply that either package
can currently be installed from npm.

## Required environment variables

Both variables are already listed in the root [`.env.example`](../../.env.example).
The workflow references environment-variable names only. Never put token or
API-key values in `workflow.yaml`.

| Variable | Used by | Description |
| --- | --- | --- |
| `GITHUB_TOKEN` | `fetch-pr`, `post-summary` | A GitHub token for the target repository. It must be able to read the pull request and write a comment. |
| `ANTHROPIC_API_KEY` | `summarize` | An Anthropic API key used by ClaudeNode. |

For a fine-grained personal access token, grant **Pull requests: read** for
`get-pr` and **Issues: write** or **Pull requests: write** for
`create-comment`. For a classic token, use `public_repo` for public
repositories or `repo` when private-repository access is required. A GitHub App
installation needs the corresponding repository permissions as well. See
[GitHub's documentation on managing personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens).

## How to validate it today

> **This workflow cannot run end-to-end from a fresh checkout yet.** Both node
> packages are implemented but private and unpublished, and the CLI cannot
> resolve them as installed node packages. The workflow is therefore a
> configuration reference until the packages are published and installed next
> to the CLI.

Build the CLI and its workspace dependencies, then ask the CLI to validate the
workflow without executing its nodes:

```bash
pnpm turbo build --filter=cognipipe
node apps/cli/dist/index.js test examples/github-pr-summarizer/workflow.yaml
```

The structural validation should confirm that the YAML is valid, both
`dependsOn` references resolve, there are no dependency cycles, and the
execution order is `fetch-pr → summarize → post-summary`. The node-availability
checks are expected to report the two private packages as unavailable until
they are published and installed. Those availability failures describe the
package-resolution boundary; they do not mean the workflow structure is
invalid.

To validate the YAML independently of node-package availability, use the
`WorkflowParser` + `WorkflowValidator` scratch snippet from
[`examples/hello-world/README.md`](../hello-world/README.md#validate-the-yaml-now).
Build core once, save the snippet as `validate.mjs` in this directory, and
change the success message to:

```text
Valid workflow: github-pr-summarizer — 3 steps
```

Then run:

```bash
pnpm turbo build --filter=@cognipipe/core
node examples/github-pr-summarizer/validate.mjs
```

Delete `validate.mjs` before committing; it is a scratch file, not part of
this example.

## Interpolation gotchas

**Interpolate scalar leaves, not whole objects.** CogniPipe resolves
`{{ }}` expressions and converts values with `String()`. Interpolating an
object does not produce a useful summary; it produces a string representation
of the object. This workflow selects the PR title, branch names, and numeric
change counts individually.

**Do not interpolate `pullRequest.body`.** GitHub returns `null` when a pull
request has no description. The interpolation engine treats a missing or
`null` path as an `INTERPOLATION_ERROR`, rather than substituting an empty
string. The example intentionally avoids the optional body.

**`dependsOn` controls execution order.** The executor can run independent
steps in parallel. An interpolation such as
`{{ steps.fetch-pr.output.pullRequest.title }}` does not create an implicit
dependency. Every step after the first therefore declares the step whose
output it reads: `summarize` depends on `fetch-pr`, and `post-summary`
depends on `summarize`.

## Before you run it for real

**The final step posts a real comment.** Point both `repo` values at a
repository you own or are authorized to use, and set `number` and
`issueNumber` to the pull request you intend to comment on. Do not test this
against an unrelated project's repository.

The repository and pull-request number appear in both GitHub steps because
workflow-level inputs are not available yet. Keep the two `repo` values and
the two numbers in sync. The GitHub token must have permission to read that
pull request and create its comment.

The Anthropic node may incur API usage charges. Keep `maxTokens` bounded and
review the generated comment before using this pattern on a production
repository.
