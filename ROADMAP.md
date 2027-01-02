# CogniPipe Roadmap

> This is a living document. Items may shift based on community feedback.

## ✅ Phase 0 — Foundation

- [x] Monorepo scaffold (Turborepo + pnpm workspaces)
- [x] GitHub Actions: auto-assignment, 48-hour rule, CI, release, label-sync
- [x] Community documentation and issue templates
- [x] `@cognipipe/types` — shared TypeScript types _(Published to npm)_
- [x] `@cognipipe/sdk` — BaseNode class + decorators _(Published to npm)_
- [x] `@cognipipe/core` — WorkflowParser, WorkflowValidator, WorkflowExecutor _(Published to npm)_
- [x] `@cognipipe/node-http` — generic HTTP node _(Published to npm)_
- [x] `@cognipipe/node-openai` — OpenAI integration _(implemented, not yet published)_
- [x] `cognipipe` CLI — run and test commands _(Published to npm)_

## 🔄 Phase 1 — Node Ecosystem

- [x] `@cognipipe/node-anthropic` _(implemented, not yet published)_
- [x] `@cognipipe/node-slack` — postMessage + postToThread _(implemented, not yet published)_
- [x] `@cognipipe/node-github` — list-issues / get-pr / create-comment _(implemented, not yet published)_
- [x] `@cognipipe/node-transform` — pick / parseCsv / template / jsonPath / regexExtract _(implemented, not yet published)_
- [x] Parallel node execution (DAG)
- [x] Retry logic with exponential backoff _(Shipped in `@cognipipe/core`)_
- [x] Context variable interpolation _(Shipped in `@cognipipe/core`)_
- [ ] First publish + npm Trusted Publisher setup for the six private node packages
- [x] Wire `RetryManager` into the AI and integration nodes' HTTP 429 handling — opt-in `rateLimitPolicy` on OpenAI, Anthropic, Slack and GitHub _(node-http has none)_
- [x] Opt-in credential-destination allow-listing — `COGNIPIPE_ALLOWED_ENV_VARS` (`tokenEnv` / `apiKeyEnv` / `webhookUrlEnv` names) and `COGNIPIPE_ALLOWED_HOSTS` (`baseUrl` / `url` / webhook-origin hosts)

## 🔮 Phase 2 — Developer Experience

- [ ] `cognipipe init` interactive scaffolder
- [ ] `cognipipe install` node package manager
- [ ] Docusaurus documentation site
- [x] `@cognipipe/testing` — MockContext + NodeTestRunner _(implemented, intentionally unpublished)_
- [ ] VS Code extension (syntax highlighting for workflow.yaml)

## 🌍 Phase 3 — Community & Scale

- [ ] Public node registry
- [ ] Workflow templates marketplace
- [ ] `@cognipipe/node-webhook` — inbound webhook trigger
- [x] Scheduled workflow execution — `WorkflowScheduler` + cron engine _(Shipped in `@cognipipe/core`)_
- [ ] Web dashboard (optional, React-based)

---

_Have an idea? Open a [discussion](../../discussions/categories/ideas)._
