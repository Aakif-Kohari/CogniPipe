# @cognipipe/node-discord

Discord integration node for CogniPipe workflows. Posts plain-text and rich
embed messages to a Discord channel through a
[webhook](https://discord.com/developers/docs/resources/webhook), using Node's
built-in `fetch` (no Discord SDK dependency, no bot token, no gateway
connection).

> **Status:** private package, not yet published to npm. First-publish and
> Trusted Publisher setup on npmjs.com is a maintainer task tracked
> separately — this package stays `"private": true` until that's done.

## Discord setup

This node uses a **webhook**, not a bot. A webhook URL is a credential —
anyone who has it can post to the channel — so the node reads it from an
environment variable, never from workflow config.

1. In Discord, open the channel you want to post to.
2. Go to **Edit Channel → Integrations → Webhooks** and create a webhook
   (you can also set its display name and avatar here; both can still be
   overridden per message with `username`/`avatarUrl`).
3. Copy the webhook URL. It looks like:
   `https://discord.com/api/webhooks/<id>/<token>`
4. Export it as an environment variable:

   ```bash
   export DISCORD_WEBHOOK_URL="https://discord.com/api/webhooks/your-id/your-token"
   ```

   Never commit this value. If it ever leaks, delete the webhook in Discord
   and create a new one — that invalidates the old URL immediately.

   To post into a specific thread instead of the channel itself, append
   Discord's `thread_id` query parameter to the stored URL
   (`...?thread_id=<numeric thread ID>`). The node preserves a valid
   `thread_id` (a single decimal snowflake) alongside its own `wait=true`
   and drops every other query parameter; a malformed `thread_id` fails
   locally with `NODE_CONFIG_INVALID` before any request is sent.

## SendMessageNode

### Usage

Plain text:

```yaml
steps:
  - name: notify
    uses: '@cognipipe/node-discord'
    config:
      content: 'Deployment complete!'
```

Embeds:

```yaml
steps:
  - name: release-notes
    uses: '@cognipipe/node-discord'
    config:
      embeds:
        - title: 'v1.2.0 released'
          description: 'See the changelog for details.'
          color: 5814783
          fields:
            - name: 'Status'
              value: 'published'
              inline: true
```

Downstream steps can read the result via:

```yaml
messageId: '{{ steps.notify.output.messageId }}'
channelId: '{{ steps.notify.output.channelId }}'
```

### Config

| Field             | Type                                   | Required | Default                 | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------- | -------------------------------------- | -------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webhookUrlEnv`   | `string`                               | —        | `'DISCORD_WEBHOOK_URL'` | **Name** of the env var holding the full webhook URL — a valid environment variable name (letters, digits, underscores; not starting with a digit). The node reads `process.env[webhookUrlEnv]` — never put a real webhook URL in config; a value that is not a valid variable name is rejected without being echoed into errors. When the operator sets `COGNIPIPE_ALLOWED_ENV_VARS` or `COGNIPIPE_ALLOWED_HOSTS`, the variable and the webhook host must be listed. |
| `content`         | `string`                               | ⚠️       | —                       | Plain message text, 1–2000 characters.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `embeds`          | `object[]`                             | ⚠️       | —                       | Rich embeds (see Embed structure), 1–10 items. Combined embed text must be at most 6000 characters.                                                                                                                                                                                                                                                                                                                                                                   |
| `username`        | `string`                               | —        | webhook's name          | Overrides the webhook's display name for this message, 1–80 characters. Sent as `username`.                                                                                                                                                                                                                                                                                                                                                                           |
| `avatarUrl`       | `string` (URL)                         | —        | webhook's avatar        | Overrides the webhook's avatar for this message. Must be `https://`. Sent as `avatar_url`.                                                                                                                                                                                                                                                                                                                                                                            |
| `allowedMentions` | `('users' \| 'roles' \| 'everyone')[]` | —        | `[]` (no pings)         | Mention kinds Discord may ping for this message. Sent as `allowed_mentions.parse`. See [Mentions](#mentions-default-to-no-pings).                                                                                                                                                                                                                                                                                                                                     |

⚠️ At least one of `content` or `embeds` is required.

### Embed structure

Each embed is an object with these optionally-present fields. Limits mirror
Discord's own limits, so violations fail locally with `NODE_CONFIG_INVALID`
instead of as an opaque Discord 400. As in Discord's Embed Limits, leading
and trailing whitespace does not count toward any character limit (values
are sent exactly as configured; Discord trims them itself). All URL fields
accept only `http://` and `https://` URLs — other schemes (including
`attachment://`, since this node does not upload files) are rejected locally.

| Field          | Type                          | Limits                                                                             |
| -------------- | ----------------------------- | ---------------------------------------------------------------------------------- |
| `title`        | `string`                      | 1–256 characters (excluding leading/trailing whitespace)                           |
| `description`  | `string`                      | 1–4096 characters (excluding leading/trailing whitespace)                          |
| `url`          | `string` (URL)                | Title link; http(s) only                                                           |
| `color`        | `number` (integer)            | 0–16777215 (decimal RGB, e.g. `0x5865f2` written in decimal)                       |
| `timestamp`    | `string` (ISO 8601 date-time) | e.g. `2026-12-13T10:00:00.000Z`; must be UTC, ending in `Z`                        |
| `author`       | `{ name, url?, iconUrl? }`    | `name` 1–256 characters (trimmed); URLs http(s) only; `iconUrl` sent as `icon_url` |
| `footer`       | `{ text, iconUrl? }`          | `text` 1–2048 characters (trimmed); `iconUrl` http(s) only, sent as `icon_url`     |
| `thumbnailUrl` | `string` (URL)                | http(s) only; sent as `thumbnail: { url }`                                         |
| `imageUrl`     | `string` (URL)                | http(s) only; sent as `image: { url }`                                             |
| `fields`       | `{ name, value, inline? }[]`  | At most 25 fields; `name` 1–256, `value` 1–1024 characters (trimmed)               |

The **combined** text of all embeds — titles, descriptions, author names,
footer text, and every field name and value, each excluding leading/trailing
whitespace — must be at most 6000 characters (Discord's limit for a single
message).

Keys that are not set are omitted from the request entirely.

### Mentions default to no pings

`allowed_mentions.parse` defaults to `[]`, and the key is **always sent**
(omitting it would let Discord ping `@everyone`, users, and roles by
default). Workflow content is often interpolated from external data — a
fetched summary, an issue title, a commit message — and an unexpected
`@everyone` must never be able to ping the whole server. Only the kinds you
list in `allowedMentions` may ping:

```yaml
config:
  content: '<@123456789> your build finished'
  allowedMentions: ['users'] # only user mentions ping
```

### Output

A successful send returns a `SendMessageNodeOutput`:

```typescript
{
  ok: true;
  messageId: string; // ID of the message Discord created
  channelId: string; // ID of the channel it was posted to
}
```

The node requests `?wait=true`, so Discord returns the created message
instead of an empty `204`. A `200` response missing `id` or `channel_id`
is treated as an error, not a partial success.

## Errors

All failures are `CogniPipeError`s. The webhook URL and token **never**
appear in any error message, context, cause, log, or output; anything
echoed back from Discord is redacted (URL and token removed) and truncated
to 500 characters.

| Code                    | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_CONFIG_INVALID`   | `webhookUrlEnv` is not a valid environment variable name (the supplied value is never echoed — e.g. a webhook URL pasted into the field); missing/blank `webhookUrlEnv` variable (the message names the variable, never its value); the env value is not an `https://discord.com/api/webhooks/<id>/<token>` URL on an allowed Discord host (`discord.com`, `discordapp.com`, `ptb.discord.com`, `canary.discord.com`), on https with no non-standard port, with a token using only letters, digits, `-`, `_`, and `.` (percent-encoded tokens are rejected); neither `content` nor `embeds`; any field limit exceeded (content >2000, >10 embeds, >25 fields, combined embed text >6000, etc.); non-https `avatarUrl`. No request is sent. |
| `STEP_EXECUTION_FAILED` | HTTP 400 (Discord's `message` is included); HTTP 401/404 with a hint to recreate the webhook; HTTP 429 (message includes Discord's `retry_after` in seconds); any other non-2xx; a redirect (refused — see below); network failure; timeout after 30 s; a response body that is not JSON; an empty successful response (Discord returned no message object — the message may have been posted, so check before retrying); a success response missing `id` or `channel_id`.                                                                                                                                                                                                                                                                 |

### Error handling notes

- **401 / 404** almost always mean the webhook was deleted or its token is
  wrong. Recreate the webhook in Discord (Edit Channel → Integrations →
  Webhooks) and update the environment variable.
- **429** is surfaced immediately with Discord's `retry_after` value. This
  node does not retry automatically in v1. You may set `retry:` on the step,
  but note that retries re-run the whole send: safe for 429 (nothing was
  posted), but after a timeout or 5xx a retry can post the message twice. Those failures (and an
  unreadable or malformed success response) carry `context.outcomeUnknown: true`; set
  `retry: { …, onUnknownOutcome: stop }` to make the engine refuse to repeat them.
- **Redirects are refused.** The webhook URL is a credential, so the node
  sends with `redirect: 'manual'` and rejects any 3xx response instead of
  following it to another host.
- **Timeout:** requests (including reading the response body) abort after
  30 seconds.
- **Causes are sanitized.** The original fetch error is never attached
  unsanitized as a cause, because fetch failures can embed the request URL.
  A new error with the secret redacted and the text truncated is used
  instead.

### Troubleshooting

| Symptom                                                              | Likely cause                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_CONFIG_INVALID` … is not set                                   | The variable named by `webhookUrlEnv` is not exported in the environment the workflow runs in. Check the name — config holds the variable _name_, not the URL.                                                                                            |
| `NODE_CONFIG_INVALID` … does not contain a valid Discord webhook URL | The value is not `https://discord.com/api/webhooks/<digits>/<token>` (or an allowed Discord host). Common mistakes: trailing `/messages` path (that's the bot API shape, not webhooks), a channel URL instead of the webhook URL, or an `http://` scheme. |
| HTTP 401 / 404                                                       | Webhook deleted or token changed. Recreate the webhook and update the env var.                                                                                                                                                                            |
| HTTP 400 "Invalid Form Body"                                         | A limit Discord enforces beyond this node's checks, or a value Discord rejects. The error includes Discord's `message`.                                                                                                                                   |
| HTTP 429                                                             | Rate limited. Wait `retry_after` seconds; consider step `retry:` with backoff.                                                                                                                                                                            |
| Timeout after 30000ms                                                | Network/Discord outage, or a stalled response. Retry later — carefully, the message may already have been posted.                                                                                                                                         |
