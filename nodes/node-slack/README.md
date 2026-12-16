# @cognipipe/node-slack

Slack integration node for CogniPipe workflows. Posts plain-text and
[Block Kit](https://api.slack.com/block-kit) messages to a Slack channel — or as a reply inside an
existing thread — through the
[`chat.postMessage`](https://api.slack.com/methods/chat.postMessage) Web API method, using Node's
built-in `fetch` (no `@slack/web-api` dependency).

> **Status:** private package, not yet published to npm. First-publish and
> Trusted Publisher setup on npmjs.com is a maintainer task tracked
> separately — this package stays `"private": true` until that's done.

## Slack setup

1. Create a Slack app at [api.slack.com/apps](https://api.slack.com/apps).
2. Under **OAuth & Permissions**, add the **`chat:write`** bot token scope.
3. Install the app to your workspace and copy the **Bot User OAuth Token** (`xoxb-…`).
4. Export it as an environment variable — the node reads the token from the environment, never from config:

   ```bash
   export SLACK_BOT_TOKEN="xoxb-your-token"
   ```

5. **Invite the bot to the channel** it should post in (`/invite @YourBotName`). Without this, Slack
   answers `not_in_channel` (or `channel_not_found` for private channels).

## SlackMessageNode

### Usage

Plain text:

```yaml
steps:
  - name: notify
    uses: '@cognipipe/node-slack'
    config:
      channel: '#engineering'
      text: 'Deployment complete!'
```

Block Kit, with `text` as the notification fallback — the flagship HTTP → AI → Slack workflow:

```yaml
steps:
  - name: fetch-data
    uses: '@cognipipe/node-http'
    config:
      url: 'https://example.com/data'

  - name: summarize
    uses: '@cognipipe/node-anthropic'
    dependsOn: ['fetch-data']
    config:
      model: claude-sonnet-5
      prompt: 'Summarize: {{ steps.fetch-data.output.body }}'

  - name: deliver
    uses: '@cognipipe/node-slack'
    dependsOn: ['summarize']
    retry:
      attempts: 3
      delayMs: 5000
    config:
      channel: C0123ABCD
      text: 'Daily summary is ready'
      blocks:
        - type: header
          text: { type: plain_text, text: 'Daily summary' }
        - type: section
          text: { type: mrkdwn, text: '{{ steps.summarize.output.content }}' }
```

Downstream steps can read the result via:

```yaml
channel: '{{ steps.deliver.output.channel }}'
ts: '{{ steps.deliver.output.ts }}'
```

Reply inside a thread — post a message, then answer under it using the first message's `ts`
(`action: postToThread`):

```yaml
steps:
  - name: announce
    uses: '@cognipipe/node-slack'
    config:
      channel: '#ops'
      text: 'Deploy started'

  - name: follow-up
    uses: '@cognipipe/node-slack'
    dependsOn: ['announce']
    config:
      action: postToThread
      channel: '{{ steps.announce.output.channel }}'
      threadTs: '{{ steps.announce.output.ts }}'
      text: 'Deploy finished ✅'
      # replyBroadcast: true  # also show this reply in the channel
```

### Config

The config is an `action`-keyed discriminated union with two actions: `postMessage` (what you get when
`action` is omitted) and `postToThread`. Both share the same fields; `postToThread` adds `threadTs`
and `replyBroadcast`.

| Field             | Type                                                 | Required              | Default                   | Notes                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------- | --------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `action`          | `'postMessage' \| 'postToThread'`                    | —                     | `'postMessage'`           | Which operation to run. An unknown value fails with `NODE_CONFIG_INVALID`.                                                                                                                           |
| `channel`         | `string`                                             | ✅                    | —                         | `"#general"` or a channel ID such as `"C0123ABCD"`. Channel IDs are more robust — they survive renames. Must be non-empty.                                                                           |
| `text`            | `string`                                             | ⚠️                    | —                         | Plain-text / mrkdwn message. When `blocks` is also set, this is the notification fallback. Must be non-empty if provided.                                                                            |
| `blocks`          | `object[]`                                           | ⚠️                    | —                         | Block Kit blocks, forwarded to Slack **unchanged**. 1–50 items; each must have a string `type`. The rest of each block is not validated here — Slack reports invalid blocks.                         |
| `tokenEnv`        | `string`                                             | —                     | `'SLACK_BOT_TOKEN'`       | **Name** of the env var holding the bot token. The node reads `process.env[tokenEnv]` — never put a raw token in config.                                                                             |
| `unfurlLinks`     | `boolean`                                            | —                     | Slack's default           | Sent as `unfurl_links`. Omitted from the request when not set.                                                                                                                                       |
| `baseUrl`         | `string` (URL)                                       | —                     | `https://slack.com/api`   | Override for proxies / test servers. **Must be `https://`** so the token is never sent in cleartext, without `user:password@`.                                                                       |
| `rateLimitPolicy` | `{ maxRetries, initialDelayMs, respectRetryAfter? }` | —                     | —                         | Opt-in retry of HTTP 429 only; see [Rate limits](#rate-limits).                                                                                                                                      |
| `threadTs`        | `string`                                             | ✅ for `postToThread` | —                         | `postToThread` only. The parent message's `ts`, e.g. `"1712345678.000100"` — digits, a dot, digits. Sent as `thread_ts`. Not trimmed: surrounding whitespace is rejected with `NODE_CONFIG_INVALID`. |
| `replyBroadcast`  | `boolean`                                            | —                     | Slack's default (`false`) | `postToThread` only. Sent as `reply_broadcast`: also show the reply in the channel, not just in the thread. Omitted from the request when not set.                                                   |

⚠️ At least one of `text` or `blocks` is required, for both actions.

> **`threadTs` is only read by `postToThread`.** If `action` is omitted the config is treated as
> `postMessage`, a `threadTs` in it is ignored, and a new top-level message is posted. Always set
> `action: postToThread` when replying. Use the **parent** message's `ts`, not the `ts` of one of its
> replies (Slack's guidance for `thread_ts`).

> **YAML Quoting:** When you hard-code a `ts` in YAML, quote it (`threadTs: '1712345678.000100'`).
> Unquoted, YAML reads it as a number and the config is rejected. Values interpolated from
> a previous step are already strings.

### Output

`postMessage` returns a `SlackMessageNodeOutput`:

```typescript
{
  ok: true;
  channel: string; // channel ID Slack resolved, e.g. "C0123ABCD" (even if you configured "#general")
  ts: string; // message timestamp, e.g. "1712345678.000100"
}
```

`ts` identifies the message; it is what a threaded reply uses as `threadTs`.

`postToThread` returns a `SlackThreadReplyOutput`:

```typescript
{
  ok: true;
  channel: string; // channel ID Slack resolved, e.g. "C0123ABCD"
  ts: string; // the reply's own timestamp, e.g. "1712345679.000200"
  threadTs: string; // echoes the parent's ts — the threadTs you configured
}
```

## Errors

All failures are `CogniPipeError`s. Error messages never contain the bot token, and any response content
echoed into a message is redacted and truncated to 500 characters.

| Code                    | When                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_CONFIG_INVALID`   | Missing/empty `tokenEnv` variable (the message names the variable, not a value); neither `text` nor `blocks`; empty `channel`; more than 50 blocks or a block without a string `type`; unknown `action`; `baseUrl` that is not `https://`; for `postToThread`, a missing or malformed `threadTs` (not `digits.digits`, including surrounding whitespace) or a non-boolean `replyBroadcast`. No request is sent. |
| `STEP_EXECUTION_FAILED` | Network failure or timeout (30 s) — a sanitized copy of the original error (redacted and bounded) is attached as `.cause`; HTTP 429 (message includes the `Retry-After` value); any other non-2xx status; a body that is not JSON; Slack `ok: false`; a success response missing `channel` or `ts`.                                                                                                             |

### Slack API errors

Slack answers most failures with **HTTP 200** and `{ "ok": false, "error": "…" }`, so the node checks
the `ok` field, not just the HTTP status. The error code is included in the message, with a hint for
the common ones:

| Slack error                                   | What to do                                                                          |
| --------------------------------------------- | ----------------------------------------------------------------------------------- |
| `invalid_auth`, `not_authed`, `token_revoked` | The token in `tokenEnv` is wrong, revoked or for another workspace.                 |
| `channel_not_found`                           | Check `channel`. Private channels are only visible to the bot after it is invited.  |
| `not_in_channel`                              | Invite the bot: `/invite @YourBotName`.                                             |
| `missing_scope`                               | Add the scope named in the message (at least `chat:write`), then reinstall the app. |
| `is_archived`                                 | The channel is archived.                                                            |
| `invalid_blocks`                              | Validate `blocks` in Slack's Block Kit Builder.                                     |

`postToThread` goes through the same code path, so every error above applies to it too. Thread-specific
Slack errors (for example `cannot_reply_to_message` or `restricted_action_thread_locked`) are reported
with Slack's error code in the message, without a built-in hint.

### Rate limits

HTTP 429 is surfaced immediately, with Slack's `Retry-After` value in the message, unless you opt in:

- **`rateLimitPolicy`** (node config) retries **only** HTTP 429 — nothing was posted — with exponential
  backoff, using Slack's `Retry-After` unless `respectRetryAfter: false`. `maxRetries` is 1–10 and
  `initialDelayMs` is 100–60 000. A provider `Retry-After` above 300 s fails the step instead of waiting.
- **`retry:`** (step level) re-runs the whole call after any failure; see the warning below.

```yaml
config:
  channel: '#alerts'
  text: 'Deploy finished'
  rateLimitPolicy:
    maxRetries: 3
    initialDelayMs: 1000
```

> **Retries can duplicate messages.** `retry:` re-runs the whole call after any failure, including a
> timeout or 5xx where Slack may already have posted the message. It is safe for HTTP 429 (nothing was
> posted); for other failures a retry can post the message twice. Set
> `retry: { …, onUnknownOutcome: stop }` to make the engine refuse to repeat an attempt whose
> outcome is unknown.

## Security

- **Credential allow-lists (opt-in).** Set `COGNIPIPE_ALLOWED_ENV_VARS` (comma-separated names or `PREFIX*`) and
  `COGNIPIPE_ALLOWED_HOSTS` (exact hosts or `*.example.com`) in the environment that runs `cognipipe`, and the
  node refuses to read any other variable or send the bot token to any other host (`NODE_CONFIG_INVALID`). The
  policy comes from the process environment, never from the workflow file. Unset means no restriction.
- **No redirects.** The request is sent with `redirect: 'manual'` and any 3xx response is rejected explicitly,
  so the bot token is never forwarded to another location and the failure is never marked `outcomeUnknown`.
- **Unknown outcome.** When a post fails after the request was sent — timeout, dropped connection, HTTP 5xx, an
  unreadable success response, or a response without a boolean `ok` — the error carries `context.outcomeUnknown: true`: Slack may already have posted the
  message. Check the channel before retrying.
