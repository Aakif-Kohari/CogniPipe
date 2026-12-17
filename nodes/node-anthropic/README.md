# @cognipipe/node-anthropic

Anthropic Claude integration node for CogniPipe workflows.

> **Status:** private package, not yet published to npm. First-publish and
> Trusted Publisher setup on npmjs.com is a maintainer task tracked
> separately — this package stays `"private": true` until that's done.

## ClaudeNode

### Usage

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
      apiKeyEnv: ANTHROPIC_API_KEY
```

Downstream steps can read the result via:

```yaml
message: '{{ steps.summarize.output.content }}'
tokens: '{{ steps.summarize.output.aiMeta.totalTokens }}'
model: '{{ steps.summarize.output.aiMeta.modelUsed }}'
```

### Config

| Field             | Type                                                 | Required | Default                        | Notes                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------- | ---------------------------------------------------- | -------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`           | `'claude-sonnet-5' \| 'claude-haiku-4-5-20251001'`   | ✅       | —                              | Passed verbatim to the Messages API.                                                                                                                                                                                                                                                                                                                                                   |
| `prompt`          | `string`                                             | ✅       | —                              | Sent as a single `user` message. Must be non-empty.                                                                                                                                                                                                                                                                                                                                    |
| `apiKeyEnv`       | `string`                                             | —        | `'ANTHROPIC_API_KEY'`          | **Name** of the env var holding your Anthropic API key. The node reads `process.env[apiKeyEnv]` — never put a raw key in config.                                                                                                                                                                                                                                                       |
| `provider`        | `string`                                             | —        | `'anthropic'`                  | Logging/labeling only. Never branched on.                                                                                                                                                                                                                                                                                                                                              |
| `baseUrl`         | `string` (URL)                                       | —        | `https://api.anthropic.com/v1` | Override for proxies, Bedrock, etc. **Must be `https://`** to prevent sending the API key in cleartext. Insecure local gateways are not supported in v1. A URL containing `user:password@` is rejected.                                                                                                                                                                                |
| `maxTokens`       | `number` (positive int)                              | —        | `1024`                         | **Required by Anthropic's API** (unlike OpenAI, where it's optional) — the API returns a 400 without it, so this node always sends it.                                                                                                                                                                                                                                                 |
| `temperature`     | `number` (0–1)                                       | —        | provider default               | Forwarded as `temperature`. **Note:** Anthropic's range is strictly `0` to `1`, unlike OpenAI's `0` to `2`. A value above `1` throws a config validation error.                                                                                                                                                                                                                        |
| `streaming`       | `boolean`                                            | —        | `false`                        | **Not supported in v1.** Setting this to `true` throws `CogniPipeError(NODE_CONFIG_INVALID)` — Anthropic's API returns Server-Sent Events for streaming, and this node doesn't yet aggregate them into a single `AiNodeOutput`.                                                                                                                                                        |
| `capabilities`    | `AiProviderCapability[]`                             | —        | —                              | Inherited from `AiProviderConfig`. Accepted by the shared type; this node doesn't yet gate behavior on it.                                                                                                                                                                                                                                                                             |
| `rateLimitPolicy` | `{ maxRetries, initialDelayMs, respectRetryAfter? }` | —        | —                              | Opt-in. When set, an HTTP 429 is retried with exponential backoff (`maxRetries` 1–10, `initialDelayMs` 100–60 000), using the provider's `Retry-After` header unless `respectRetryAfter: false`; `aiMeta.retryCount` reports the retries used. A provider `Retry-After` above 300 s fails the step instead of waiting. Without the field a 429 fails immediately. Only 429 is retried. |

### Output (`AiNodeOutput`)

- `content` — the model's text response (extracted from the first `text` block in the `content` array).
- `aiMeta.inputTokens` / `outputTokens` / `totalTokens` — normalized from Anthropic's `usage.input_tokens` / `usage.output_tokens`. **`totalTokens` is computed locally** as `inputTokens + outputTokens`, because Anthropic's API does not return a `total_tokens` field the way OpenAI's does.
- `aiMeta.modelUsed` — the exact model Anthropic served (may differ from the configured alias).
- `aiMeta.providerUrlUsed`, `latencyMs`, `retryCount` (`0` unless `rateLimitPolicy` retried a 429), `fallbackUsed` (always `false` in v1), `completionReason` (always `'success'` in v1).

## Errors

- Missing/unset `apiKeyEnv` → `CogniPipeError(NODE_CONFIG_INVALID)`.
- Invalid `model`, empty `prompt`, out-of-bounds `temperature` (> 1), `streaming: true`, or insecure `baseUrl` (not `https://`) → `CogniPipeError(NODE_CONFIG_INVALID)`.
- Non-2xx response from Anthropic → `CogniPipeError(STEP_EXECUTION_FAILED)` (message includes the HTTP status).
- Network failure or request timeout (30s) → `CogniPipeError(STEP_EXECUTION_FAILED)`.
- Malformed response → `CogniPipeError(STEP_EXECUTION_FAILED)`.
- A response with no `text` content block (e.g. only tool-use or refusal blocks) → `CogniPipeError(STEP_EXECUTION_FAILED)`.
- A redirect response (3xx) → `CogniPipeError(STEP_EXECUTION_FAILED)`; redirects are never followed.
- `apiKeyEnv`/`baseUrl` outside the operator allow-lists (see [Security](#security)) → `CogniPipeError(NODE_CONFIG_INVALID)`.
- HTTP 429 with `rateLimitPolicy` set: retried, then `CogniPipeError(STEP_EXECUTION_FAILED)` once `maxRetries` is exhausted.
- A timeout, dropped connection, HTTP 5xx, or unreadable or malformed response after the request was sent carries `context.outcomeUnknown: true`: the provider may have processed (and billed) the call.
- Provider error bodies are redacted and truncated to 500 characters in the message.

## Security

- **Credential allow-lists (opt-in).** Set `COGNIPIPE_ALLOWED_ENV_VARS` (comma-separated names or `PREFIX*`) and
  `COGNIPIPE_ALLOWED_HOSTS` (exact hosts or `*.example.com`) in the environment that runs `cognipipe` and this node
  refuses to read any other variable or send the key to any other host (`NODE_CONFIG_INVALID`). The policy
  comes from the process environment, never from the workflow file. Unset means no restriction.
- **No redirects.** The request is sent with `redirect: 'manual'` and any 3xx response is rejected explicitly,
  so the API key is never forwarded to another location and the failure is never marked `outcomeUnknown`.
- **Scrubbed errors.** The API key never appears in an error message, `context` or `.cause`; response text echoed
  into a message is redacted and truncated to 500 characters, and a malformed response is described by shape and
  a short excerpt rather than echoed. A timeout error records only the host of `baseUrl` in its context, never the full URL;
  keep the key in the variable named by `apiKeyEnv`.
