# Contributing to CogniPipe

Thank you for investing your time! All contributions are valued.

---

## Table of Contents

1. [Before You Start](#before-you-start)
2. [Setting Up the Repo](#setting-up-the-repo)
3. [Project Structure](#project-structure)
4. [The 48-Hour Assignment Rule](#the-48-hour-assignment-rule)
5. [Making a Contribution](#making-a-contribution)
6. [Building a New Node](#building-a-new-node) ← most common contribution
7. [AI Provider Nodes](#ai-provider-nodes)
8. [Error Redaction & Credential Safety](#error-redaction--credential-safety)
9. [Testing Requirements](#testing-requirements)
10. [Commit & Branch Conventions](#commit--branch-conventions)
11. [PR Process](#pr-process)
12. [Code Style](#code-style)

---

## Before You Start

- Browse [open issues](../../issues?q=is%3Aissue+is%3Aopen+no%3Aassignee)
- Comment `.take` on the issue you want - the bot will assign you automatically
- Read this entire file before opening a PR

---

## Setting Up the Repo

**Prerequisites:** Node.js >= 22, pnpm >= 11.10.0, git

> Tip: `corepack enable` (bundled with Node.js) will automatically use the exact
> pnpm version this project expects. Installing pnpm via `npm install -g pnpm`
> also works fine, just with a slightly slower cosmetic warning on startup —
> not a functional problem.
>
> **Node.js 25+:** Corepack was removed from the default Node.js distribution
> starting in v25. Run `npm install --global corepack@latest` first, then
> `corepack enable` as normal.

```bash
# 1. Fork the repository on GitHub

# 2. Clone your fork
git clone https://github.com/YOUR_USERNAME/CogniPipe.git
cd cognipipe

# 3. Enable Corepack (downloads and uses the exact pinned pnpm version)
corepack enable

# OR Install pnpm directly via npm
# (The --allow-scripts flag ensures pnpm's install scripts aren't blocked by strict npm configs)
npm install --global pnpm --allow-scripts=pnpm

# 4. Install all dependencies
pnpm install

# 5. Build dependency packages
pnpm turbo build --filter=@cognipipe/types --filter=@cognipipe/sdk

# 6. Verify everything works
pnpm test
pnpm lint
pnpm type-check
```

---

## The 48-Hour Assignment Rule

When you claim an issue, you have **48 hours** to link a Draft PR or commit.

- Request an extension by replying on the issue - always granted for genuine effort.
- No response - automatic unassignment so others can contribute.
- If the bot could not assign you automatically, a maintainer assigns you by hand and the 48 hours start from that assignment.

---

## Building a New Node

Every node lives in `nodes/node-<service>/` and must follow this structure:

```
nodes/node-myservice/
├── src/
│   ├── MyServiceNode.ts    ← extends BaseNode
│   └── index.ts            ← named export only
├── __tests__/
│   └── MyServiceNode.test.ts
├── package.json            ← name: @cognipipe/node-myservice
├── tsconfig.json           ← extends ../../tsconfig.base.json
└── README.md               ← REQUIRED: documents all config options
```

**Non-negotiable requirements for node PRs:**

- [ ] Extends `BaseNode` from `@cognipipe/sdk`
- [ ] Uses the `@CogniNode()` decorator with unique `type` string
- [ ] Config validated with Zod via `defineConfig()` from @cognipipe/sdk
- [ ] Zero real API calls in tests (mock everything)
- [ ] `README.md` documents every config field
- [ ] `__tests__/` has ≥ 80% coverage
- [ ] Every echoed value follows [Error Redaction & Credential Safety](#error-redaction--credential-safety)

---

## AI Provider Nodes

`node-openai` and `node-anthropic` are the two reference implementations. They look similar, which is exactly the trap: **do not copy one provider's schema or request-building code into another provider's node verbatim.** The differences below are real API differences.

| Concern           | OpenAI                                            | Anthropic                                               |
| ----------------- | ------------------------------------------------- | ------------------------------------------------------- |
| Auth header       | `Authorization: Bearer <key>`                     | `x-api-key: <key>` **plus** `anthropic-version`         |
| `max_tokens`      | Optional                                          | **Required** (the node defaults it to 1024)             |
| `temperature`     | 0.0 – 2.0                                         | 0.0 – 1.0                                               |
| `totalTokens`     | Returned by the API (`usage.total_tokens`)        | **Not returned** — compute `inputTokens + outputTokens` |
| Token field names | `usage.prompt_tokens` / `usage.completion_tokens` | `usage.input_tokens` / `usage.output_tokens`            |

Rules for every AI provider node:

1. Read the key with `process.env[config.apiKeyEnv]`. `apiKeyEnv` holds the **variable name**, never the key. Never accept a raw key in config.
2. `config.provider` is a **logging label only**. Never branch on it; `baseUrl` is the routing discriminator.
3. `totalTokens` must equal `inputTokens + outputTokens`. OpenAI returns it as `usage.total_tokens`; Anthropic does not return it, so the node must compute it. Assert the invariant in your node's tests, as the existing nodes do.
4. Nodes that need a specific capability should check `config.capabilities` before the API call and throw `CogniPipeError(NODE_CONFIG_INVALID)` if it is absent (see `AiProviderConfig`). The two existing nodes do not gate on it yet.
5. Return a fully populated `aiMeta`; if metadata is unavailable, throw `STEP_EXECUTION_FAILED` rather than returning `undefined` fields.
6. In v1, `fallbackUsed` is `false` and `completionReason` is `'success'`.
7. Before reading the key or sending a request, call `assertCredentialEnvAllowed(config.apiKeyEnv, …)` and `assertCredentialHostAllowed(baseUrl, …)` from `@cognipipe/sdk`. Both do nothing unless the operator set `COGNIPIPE_ALLOWED_ENV_VARS` / `COGNIPIPE_ALLOWED_HOSTS`.
8. Retries on HTTP 429 are opt-in. Take a `rateLimitPolicy: RateLimitPolicySchema.optional()` config field (`maxRetries` 1–10, `initialDelayMs` 100–60 000), throw `RateLimitError` on a 429 **only when the policy is set**, and run the request through `RetryManager.execute()` only then. Without a policy a 429 is an ordinary `STEP_EXECUTION_FAILED`. When the header is respected (the default), a provider `Retry-After` longer than 300 s fails the step instead of being slept through; with `respectRetryAfter: false` the node uses exponential backoff instead.
9. Read a header credential with `readHeaderSafeCredential()` from `@cognipipe/sdk` (it trims, and rejects whitespace, control and non-ASCII characters with `NODE_CONFIG_INVALID` before anything is sent), and redact the trimmed value. Send `redirect: 'manual'` and reject a 3xx explicitly: `redirect: 'error'` makes fetch throw before the status is visible, which would be misreported as an unknown outcome.

---

## Error Redaction & Credential Safety

A workflow file is untrusted input, and `cognipipe run` prints `err.context` in full. Anything you put in an error message, in `context`, or in `.cause` can end up in a terminal or CI log. Use the shared helpers; do not write your own truncation or redaction:

```typescript
import { boundedErrorText, sanitizeCause, excerpt } from '@cognipipe/sdk';
```

| Helper                            | Use it for                                                         |
| --------------------------------- | ------------------------------------------------------------------ |
| `boundedErrorText(text, secrets)` | Any response body or network error text before it enters a message |
| `sanitizeCause(err, secrets)`     | The value you attach as `CogniPipeError.cause`                     |
| `excerpt(value, maxChars)`        | A single echoed identifier (header name, path, placeholder)        |
| `redactSecrets(text, secrets)`    | Removing known secret literals without bounding length             |
| `describeReceived(value)`         | Reducing a rejected value for `context.received`                   |

Rules:

- **Redact before you truncate.** Truncating first can cut a token in half; the surviving prefix escapes redaction.
- **Never re-attach the original error as `.cause`.** `util.inspect()` prints the whole chain; `sanitizeCause()` returns a _new_ `Error`.
- **Bound every echoed value.** Response bodies: 500 chars. Identifiers and rejected values: 80 chars. `defineConfig()` and `BaseNode.validateConfig()` already bound `context.received` (long strings are cut, objects become a type summary, a leading `user:password@` in a URL is masked). A short sensitive scalar is still echoed, so never put a secret in a field that can be rejected.
- **Never echo a credential-bearing URL.** Reject `user:pass@` in a `baseUrl` before the protocol check, without including the value in the message. Percent-encode `/`, `?`, `#` and `\` inside URL credentials: the raw forms cannot be told apart from the path, so the userinfo masker cannot remove them. Show a URL's query string as `?[redacted]` when you echo it.
- **Never echo parser text.** A `SyntaxError` from `response.json()` quotes part of the body, which can hold a fragment of a key that exact-match redaction cannot remove. Use a fixed message and a fixed `.cause`.
- **Mark writes whose outcome you cannot know.** If a write (POST, PUT, PATCH, DELETE, a message, a comment) fails after the request was sent and no usable response came back, put `[OUTCOME_UNKNOWN_CONTEXT_KEY]: true` in the error's `context` (both exported by `@cognipipe/sdk`; `isOutcomeUnknown(err)` reads it). The engine copies it to `StepError` and to the `step:error` event, so an operator knows a re-run can repeat the write. Do not set it for an error the server clearly answered, for a 3xx you refused, for a configuration error raised before sending, or for a read. A workflow step can opt out of repeating such a write with `retry: { attempts: 2, delayMs: 1000, onUnknownOutcome: stop }`.

---

## Testing Requirements

| Scope           | Tool | Min Coverage |
| --------------- | ---- | ------------ |
| `packages/core` | Jest | 90%          |
| `packages/sdk`  | Jest | 90%          |
| `nodes/*`       | Jest | 80%          |
| `apps/cli`      | Jest | 70%          |

- **Run tests:** `pnpm test`
- **Run specific package:** `pnpm --filter @cognipipe/core test`
- **Watch mode:** `pnpm --filter @cognipipe/core test -- --watch`

No PR will be merged if any test fails or coverage drops below the threshold.

---

## Commit & Branch Conventions

**Branch naming:**

```
feat/node-anthropic
fix/executor-parallel-deadlock
docs/node-development-guide
chore/update-eslint-config
```

**Commit messages (Conventional Commits):**

```
feat(node-openai): add embedding node with vector output
fix(core): resolve context interpolation for nested paths
docs(contributing): add node testing requirements section
chore(deps): update zod to 3.23.8
```

---

## PR Process

1. All CI checks must pass (lint, type-check, tests, build)
2. PR description must use the template - do not delete sections
3. Link the issue with `Closes #<number>` in the PR body
4. Add a changeset: `pnpm changeset` and follow the prompts
5. A maintainer will review within 72 hours on weekdays

**Merging is strictly manual.** The maintainer merges - never self-merge.

---

## Making a Contribution

The most common contribution is a **new node package**. See [Building a New Node](#building-a-new-node) above.

For documentation, bug fixes, or core changes:

1. Fork the repo
2. Create a branch: `git checkout -b fix/your-fix-name`
3. Make changes with tests
4. Run `pnpm test && pnpm lint && pnpm type-check` — all must pass
5. Run `pnpm changeset` to document your change
6. Open a PR using the template

---

## Project Structure

```
cognipipe/
├── apps/cli/          # The `cognipipe` CLI tool
├── apps/docs/         # Docusaurus documentation site
├── packages/core/     # The workflow execution engine (maintainer-owned)
├── packages/sdk/      # BaseNode class — what every node extends
├── packages/types/    # Shared TypeScript interfaces
├── packages/testing/  # Test utilities for node authors
├── nodes/             # Community-contributed node packages ← contribute here
├── node-template/     # Copy this to start a new node
└── examples/          # Runnable example workflows
```

---

## Code Style

- **TypeScript strict mode** — no `any`, no `!` non-null assertions without comment
- **Named exports only** — no default exports except in `apps/`
- **apps/cli tests import with explicit `.ts` extensions** because Jest's ESM mode requires it; this differs from the extensionless convention used in `packages/*`.
- **Comment intentions, not mechanics** — `// Validates that steps run in dependency order` not `// loops through steps`
- **Error messages must be actionable** — `throw new Error('Step "fetch" not found. Did you define it before referencing it in "dependsOn"?')`
- **Environment variables via config** — never hardcode API keys; always read from `process.env`
- Run `pnpm format` to auto-fix formatting before committing
- Every relative import in production source (`packages/*/src`, `nodes/*/src`, `apps/*/src`) needs an explicit `.js` extension. In tests, `packages/*` and `nodes/*` may omit it (Jest's `moduleNameMapper` accepts both); `apps/cli` tests must use explicit `.ts` extensions (see above).
- Use `isCogniPipeError()` in tests, never instanceof.
