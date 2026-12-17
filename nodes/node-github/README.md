# @cognipipe/node-github

GitHub integration node for CogniPipe workflows. Lists issues, reads a pull request, posts a
comment, and creates or closes an issue through the GitHub REST API, using Node's built-in `fetch` — no Octokit dependency.

> **Status:** private package, not yet published to npm. First-publish and
> Trusted Publisher setup on npmjs.com is a maintainer task tracked
> separately — this package stays `"private": true` until that's done.

## GitHubNode

### Usage

The steps below are a fragment of a workflow; add a top-level `name` and a semver `version` (see the root README) to run it.

```yaml
steps:
  - name: fetch-issues
    uses: '@cognipipe/node-github'
    config:
      action: list-issues
      repo: your-org/your-repo
      state: open
      labels: ['bug']

  - name: summarize
    uses: '@cognipipe/node-openai'
    dependsOn: ['fetch-issues']
    config:
      model: gpt-4o
      prompt: 'Summarize these issues into a daily digest: {{ steps.fetch-issues.output.text }}'
      apiKeyEnv: OPENAI_API_KEY

  - name: post-digest
    uses: '@cognipipe/node-github'
    dependsOn: ['summarize']
    config:
      action: create-comment
      repo: your-org/your-repo
      issueNumber: 1
      body: '{{ steps.summarize.output.content }}'

  - name: open-followup
    uses: '@cognipipe/node-github'
    dependsOn: ['summarize']
    # No `retry:` here — create-issue is not idempotent (see "Retries and duplicates").
    config:
      action: create-issue
      repo: your-org/your-repo
      title: 'Follow up on the daily digest'
      body: '{{ steps.summarize.output.content }}'
      labels: ['digest']
      assignees: ['octocat']

  - name: close-stale
    uses: '@cognipipe/node-github'
    config:
      action: close-issue
      repo: your-org/your-repo
      issueNumber: 12
      reason: not_planned
```

> **Interpolate `text`, not `issues`.** The engine's `{{ }}` interpolation renders objects and arrays
> as JSON, so `{{ steps.fetch-issues.output.issues }}` would inject the whole JSON array, bodies
> included, into a prompt. `list-issues` therefore also returns `text`, a compact pre-formatted
> string (`#<number> [<state>] <title>` per line) that is the better thing to interpolate.

### Config

`action` is **required** and selects which of the five shapes below applies. An unknown or missing
`action` throws `CogniPipeError(NODE_CONFIG_INVALID)`.

#### Every action

| Field             | Type                                                                               | Required | Default                    | Notes                                                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------- | -------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `action`          | `'list-issues' \| 'get-pr' \| 'create-comment' \| 'create-issue' \| 'close-issue'` | ✅       | —                          | Selects the action.                                                                                                                                                                     |
| `repo`            | `string`                                                                           | ✅       | —                          | `'owner/name'`. Must match `/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/`, and neither segment may be `.` or `..` — the value is placed into the request path, so this prevents path traversal. |
| `tokenEnv`        | `string`                                                                           | —        | `'GITHUB_TOKEN'`           | **Name** of the env var holding your GitHub token. The node reads `process.env[tokenEnv]` — never put a raw token in config.                                                            |
| `rateLimitPolicy` | `{ maxRetries, initialDelayMs, respectRetryAfter? }`                               | —        | —                          | Opt-in retry of rate-limited responses (429, and a 403 with `Retry-After` or a secondary-limit message). See [Retries and duplicates](#retries-and-duplicates).                         |
| `baseUrl`         | `string` (URL)                                                                     | —        | `'https://api.github.com'` | Override for GitHub Enterprise Server, e.g. `https://ghe.example.com/api/v3`. **Must be `https://`** so the token is never sent in cleartext.                                           |

#### `action: list-issues`

`GET /repos/{owner}/{repo}/issues`

| Field     | Type                          | Required | Default  | Notes                                           |
| --------- | ----------------------------- | -------- | -------- | ----------------------------------------------- |
| `state`   | `'open' \| 'closed' \| 'all'` | —        | `'open'` | Sent as the `state` query parameter.            |
| `labels`  | `string[]`                    | —        | —        | Comma-joined into the `labels` query parameter. |
| `perPage` | `number` (integer, 1–100)     | —        | `30`     | Sent as `per_page`.                             |
| `page`    | `number` (integer, ≥ 1)       | —        | `1`      | Sent as `page`.                                 |

#### `action: get-pr`

`GET /repos/{owner}/{repo}/pulls/{number}`

| Field    | Type                    | Required | Default | Notes                |
| -------- | ----------------------- | -------- | ------- | -------------------- |
| `number` | `number` (positive int) | ✅       | —       | Pull request number. |

#### `action: create-comment`

`POST /repos/{owner}/{repo}/issues/{number}/comments` — works for **issues and pull requests**,
because GitHub models a pull request's conversation as issue comments.

| Field         | Type                     | Required | Default | Notes                              |
| ------------- | ------------------------ | -------- | ------- | ---------------------------------- |
| `issueNumber` | `number` (positive int)  | ✅       | —       | Issue or pull request number.      |
| `body`        | `string` (1–65536 chars) | ✅       | —       | Comment text. Markdown is allowed. |

#### `action: create-issue`

`POST /repos/{owner}/{repo}/issues` — expects HTTP `201`.

| Field       | Type                     | Required | Default | Notes                                                  |
| ----------- | ------------------------ | -------- | ------- | ------------------------------------------------------ |
| `title`     | `string` (1–256 chars)   | ✅       | —       | Issue title.                                           |
| `body`      | `string` (≤ 65536 chars) | —        | —       | Issue text. Markdown is allowed.                       |
| `labels`    | `string[]`               | —        | —       | Every label must be a non-empty string.                |
| `assignees` | `string[]` (at most 10)  | —        | —       | GitHub logins; every entry must be a non-empty string. |

Only the optional fields you configure are sent; omitted ones are left out of the request body
entirely.

> **Labels and assignees can be dropped silently.** GitHub ignores `labels` and `assignees` that the
> token is not permitted to set (for example when it lacks push access to the repository) and still
> answers `201`. The created issue may therefore carry fewer labels or assignees than you asked for,
> and the step will not fail.

#### `action: close-issue`

`PATCH /repos/{owner}/{repo}/issues/{issueNumber}` with `state: 'closed'` — expects HTTP `200`.

| Field         | Type                           | Required | Default       | Notes                                        |
| ------------- | ------------------------------ | -------- | ------------- | -------------------------------------------- |
| `issueNumber` | `number` (positive int)        | ✅       | —             | Issue number — **or a pull request number**. |
| `reason`      | `'completed' \| 'not_planned'` | —        | `'completed'` | Sent as `state_reason`.                      |

> **This can close a pull request.** GitHub's issues endpoint also accepts pull request numbers, so
> if `issueNumber` belongs to a pull request, that pull request is closed (not merged). The node does
> not check what the number refers to, and a response for a pull request is returned normally.

### Output

#### `list-issues`

```yaml
action: list-issues
issues: [...] # GitHubIssueSummary[]
count: 2
text: |-
  #7 [open] Fix the flux capacitor
  #8 [closed] Ship the launch checklist
```

- `issues` — `GitHubIssueSummary[]`, each `{ number, title, state, url, author, labels, createdAt, updatedAt, body }`.
  `url` is the issue's browser URL (`html_url`), `labels` is a list of label names, `body` is `string | null`,
  and `author` is `'ghost'` when the account has been deleted.
- `count` — the number of issues **after** pull requests were filtered out.
- `text` — one line per issue, `#<number> [<state>] <title>`, joined by `\n`; an empty string when there are no issues.

GitHub's issues endpoint also returns pull requests (items carrying a `pull_request` key). This node
filters them out. Because GitHub paginates **before** that filter runs, a page can hold fewer than
`perPage` issues — even none — while later pages still have more, so don't treat `count < perPage` as
an end-of-list signal.

#### `get-pr`

- `action` — `'get-pr'`.
- `pullRequest` — `GitHubPullRequestSummary`:
  `{ number, title, state, draft, merged, author, url, body, baseRef, headRef, additions, deletions, changedFiles, createdAt, updatedAt }`.
  A merged pull request has `state: 'closed'` and `merged: true`. `body` is `string | null`.

#### `create-comment`

- `action` — `'create-comment'`.
- `id` — the new comment's ID.
- `url` — the comment's browser URL (`html_url`).
- `createdAt` — ISO 8601 timestamp.

#### `create-issue`

- `action` — `'create-issue'`.
- `number` — the new issue's number.
- `url` — the issue's browser URL (`html_url`).
- `title` — the title GitHub stored.
- `state` — the issue's state (`'open'` for a new issue).

#### `close-issue`

- `action` — `'close-issue'`.
- `number` — the issue (or pull request) number.
- `url` — its browser URL (`html_url`).
- `state` — the state GitHub reports (`'closed'`).

Downstream steps can read these via, for example:

```yaml
body: '{{ steps.fetch-pr.output.pullRequest.title }} (+{{ steps.fetch-pr.output.pullRequest.additions }})'
```

### Token scopes

The token is read from the environment variable named by `tokenEnv` (default `GITHUB_TOKEN`, already
listed in the repo's `.env.example`).

| Action           | Fine-grained token / GitHub App                                  | Classic token                                    |
| ---------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| `list-issues`    | **Issues: read**                                                 | `repo` (private repos) or `public_repo` (public) |
| `get-pr`         | **Pull requests: read**                                          | `repo` (private repos) or `public_repo` (public) |
| `create-comment` | **Issues: write** or **Pull requests: write** (either one works) | `repo` (private repos) or `public_repo` (public) |
| `create-issue`   | **Issues: write**                                                | `repo` (private repos) or `public_repo` (public) |
| `close-issue`    | **Issues: write** or **Pull requests: write** (either one works) | `repo` (private repos) or `public_repo` (public) |

The node always sends a token — a missing one is a config error, even for a public repository.

### GitHub Enterprise Server

```yaml
config:
  action: list-issues
  repo: your-org/your-repo
  baseUrl: 'https://ghe.example.com/api/v3'
  tokenEnv: GHE_TOKEN
```

### Request headers

Every call sends `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`,
`X-GitHub-Api-Version: 2022-11-28` and `User-Agent: cognipipe-node-github` (GitHub rejects requests
without a `User-Agent`). `create-comment`, `create-issue` and `close-issue` also send `Content-Type: application/json`.

## Errors

All failures are `CogniPipeError`s whose messages say what to fix. The token never appears in a
message, `context` or `.cause`, and any response text echoed into a message is truncated to 500 characters.

| Situation                                                                                                                                                                                                                                                                                                                                                                            | Code                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
| Missing or unknown `action`, malformed `repo` (including `.` / `..` segments), out-of-range `perPage` / `page`, non-positive `number` / `issueNumber`, empty or oversized `title` / `body`, more than 10 `assignees`, an empty label or assignee string, an unknown `reason`, invalid `baseUrl`                                                                                      | `NODE_CONFIG_INVALID`   |
| The `tokenEnv` variable is unset or empty (the message names the **variable**) — raised before any request is made                                                                                                                                                                                                                                                                   | `NODE_CONFIG_INVALID`   |
| The `tokenEnv` variable, after trimming surrounding whitespace, still contains whitespace, control or non-ASCII characters (a trailing newline is accepted; an internal line break is not)                                                                                                                                                                                           | `NODE_CONFIG_INVALID`   |
| `baseUrl` is not `https://`                                                                                                                                                                                                                                                                                                                                                          | `NODE_CONFIG_INVALID`   |
| `baseUrl` contains a username or password (the value is never echoed)                                                                                                                                                                                                                                                                                                                | `NODE_CONFIG_INVALID`   |
| `401` — bad or expired token (the message names the env var to check)                                                                                                                                                                                                                                                                                                                | `STEP_EXECUTION_FAILED` |
| `404` — wrong repo or number; for a private repo it **can also mean** the token cannot access it, and the message says so                                                                                                                                                                                                                                                            | `STEP_EXECUTION_FAILED` |
| `403` / `429` with `x-ratelimit-remaining: 0` — the message includes the reset time from `x-ratelimit-reset` as ISO 8601. A valid `Retry-After` header (secondary rate limit, even when quota remains) is reported as the number of seconds to wait. If both are present, both are reported. A secondary-limit 403 with no timing headers is reported as 'wait at least one minute'. | `STEP_EXECUTION_FAILED` |
| `410` — issues are disabled for this repository, **or** the issue or pull request was deleted; the message says so and includes GitHub's own `message` (token redacted, truncated to 500 characters)                                                                                                                                                                                 | `STEP_EXECUTION_FAILED` |
| `422` — the message includes GitHub's own `message`                                                                                                                                                                                                                                                                                                                                  | `STEP_EXECUTION_FAILED` |
| Any other non-2xx status                                                                                                                                                                                                                                                                                                                                                             | `STEP_EXECUTION_FAILED` |
| `create-comment` or `create-issue` receiving a success status other than `201`, or `close-issue` receiving one other than `200`                                                                                                                                                                                                                                                      | `STEP_EXECUTION_FAILED` |
| Network failure or request timeout (30 s) — a sanitized copy of the original error (message redacted, error `code` kept) is attached as `.cause`                                                                                                                                                                                                                                     | `STEP_EXECUTION_FAILED` |
| A body that is not JSON, or a success body missing fields this node relies on ("incomplete response")                                                                                                                                                                                                                                                                                | `STEP_EXECUTION_FAILED` |

A 5xx response is always surfaced immediately. Rate-limit responses (429, and the 403 cases described there) are surfaced immediately unless you set `rateLimitPolicy` (see [Retries and duplicates](#retries-and-duplicates)).

### Retries and duplicates

The node does not retry unless you opt in. Two mechanisms exist:

- **`rateLimitPolicy`** (node config: `{ maxRetries, initialDelayMs, respectRetryAfter? }`) retries only
  responses GitHub documents as "wait, then retry": HTTP 429, and a 403 that carries `Retry-After` or names the
  secondary rate limit. It backs off exponentially and honours `Retry-After` unless `respectRetryAfter: false`;
  a secondary-limit response without `Retry-After` waits 60 seconds, as GitHub asks (`respectRetryAfter: false` turns this wait off too). `initialDelayMs` is 100–60 000 and a `Retry-After` above 300 s fails the step instead of waiting.
  A primary-quota 403 (`x-ratelimit-remaining: 0`, reset up to an hour away) is **not** retried when neither `Retry-After` nor secondary-limit text is present (a 403 carrying either is retried). Nothing was
  performed on these responses, so this is safe for every action, including `create-comment` and `create-issue`.
- **`retry:`** (step level) re-runs the whole call after any failure. `create-comment` is
  **not idempotent**: if GitHub accepts the POST but the response is lost or unreadable (timeout,
  dropped connection, unreadable body), the step fails even though the comment may exist, and a retry
  posts a second one. Don't set `retry` on a `create-comment` step unless a duplicate comment is
  acceptable. A failed `create-comment` or `create-issue` whose request may have been performed
  (timeout, dropped connection, HTTP 5xx, an unreadable or unexpected success response) carries
  `context.outcomeUnknown: true`; check the repository before retrying. `close-issue`, `list-issues`, `get-pr` and
  4xx/429 failures are never flagged. To make the engine itself refuse to repeat such a write, set
  `retry: { …, onUnknownOutcome: stop }` on the step.

`create-issue` is **not idempotent** either: if GitHub creates the issue but the response is lost,
the step fails and a workflow retry creates a **duplicate issue**. **Do not configure `retry:` on a
`create-issue` step.** `close-issue` can be repeated: the issue stays closed and each attempt sends the same
`state: 'closed'` and `state_reason`. GitHub documents `state_reason` as "ignored unless state is
changed", so re-closing an already-closed issue should not be relied on to change its recorded
reason. `list-issues` and `get-pr` are read-only and safe to retry.

## Security notes

`tokenEnv` decides which environment variable is read and `baseUrl` decides where it is sent. The
node requires `https://`. By default it does not restrict either, so anyone who can change those two fields
(including through a `{{ }}` value derived from untrusted data) can send any environment variable to a host
they choose. To close that, the operator can set `COGNIPIPE_ALLOWED_ENV_VARS` (comma-separated names or
`PREFIX*`) and `COGNIPIPE_ALLOWED_HOSTS` (exact hosts or `*.example.com`) in the environment that runs
`cognipipe`; the node then refuses any other variable or host with `NODE_CONFIG_INVALID`. The policy comes from
the process environment, never from the workflow file, which could simply grant itself access. Don't run
workflows from untrusted contributors with secrets in the environment, and don't interpolate untrusted data
into `tokenEnv` or `baseUrl`.

Redirects are followed only when they stay on the configured https origin (up to 5 hops); anything
else fails the step.

## Development

```bash
pnpm --filter @cognipipe/node-github build   # emits dist/ (ESM) and dist/cjs/ (CommonJS)
pnpm --filter @cognipipe/node-github test    # jest --coverage, threshold 80%
```
