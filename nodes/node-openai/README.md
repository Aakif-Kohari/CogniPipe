# @cognipipe/node-openai

OpenAI nodes for CogniPipe workflows.

> **Status:** private package, not yet published to npm. First-publish and
> Trusted Publisher setup on npmjs.com is a maintainer task tracked
> separately — this package stays `"private": true` until that's done.

## ChatCompletionNode

### Usage

```yaml
steps:
  - name: fetch-data
    uses: '@cognipipe/node-http'
    config:
      url: 'https://example.com/data'

  - name: summarize
    uses: '@cognipipe/node-openai'
    dependsOn: ['fetch-data']
    config:
      model: gpt-4o
      prompt: 'Summarize: {{ steps.fetch-data.output.body }}'
      apiKeyEnv: OPENAI_API_KEY
```

Downstream steps can read the result via:

```yaml
message: '{{ steps.summarize.output.content }}'
tokens: '{{ steps.summarize.output.aiMeta.totalTokens }}'
model: '{{ steps.summarize.output.aiMeta.modelUsed }}'
```

### Config

| Field             | Type                                                 | Required | Default                     | Notes                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------- | ---------------------------------------------------- | -------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`           | `'gpt-4o' \| 'gpt-3.5-turbo'`                        | ✅       | —                           | Passed verbatim to the Chat Completions API.                                                                                                                                                                                                                                                                                                                                           |
| `prompt`          | `string`                                             | ✅       | —                           | Sent as a single `user` message. Must be non-empty.                                                                                                                                                                                                                                                                                                                                    |
| `apiKeyEnv`       | `string`                                             | —        | `'OPENAI_API_KEY'`          | **Name** of the env var holding your OpenAI API key. The node reads `process.env[apiKeyEnv]` — never put a raw key in config.                                                                                                                                                                                                                                                          |
| `provider`        | `string`                                             | —        | `'openai'`                  | Logging/labeling only. Never branched on.                                                                                                                                                                                                                                                                                                                                              |
| `baseUrl`         | `string` (URL)                                       | —        | `https://api.openai.com/v1` | Override for Azure OpenAI, OpenRouter, etc. **Must be `https://`** to prevent sending the API key in cleartext. Insecure local gateways are not supported in v1. A URL containing `user:password@` is rejected.                                                                                                                                                                        |
| `streaming`       | `boolean`                                            | —        | `false`                     | **Not supported in v1.** Setting this to `true` throws `CogniPipeError(NODE_CONFIG_INVALID)` — the OpenAI API returns Server-Sent Events for streaming responses, and this node doesn't yet aggregate them into a single `AiNodeOutput`.                                                                                                                                               |
| `maxTokens`       | `number` (positive int)                              | —        | provider default            | Forwarded as `max_tokens`.                                                                                                                                                                                                                                                                                                                                                             |
| `temperature`     | `number` (0–2)                                       | —        | provider default            | Forwarded as `temperature`.                                                                                                                                                                                                                                                                                                                                                            |
| `capabilities`    | `AiProviderCapability[]`                             | —        | —                           | Inherited from `AiProviderConfig`. Accepted by the shared type; this node doesn't yet gate behavior on it (no capability-specific branches exist for chat-only usage in v1).                                                                                                                                                                                                           |
| `rateLimitPolicy` | `{ maxRetries, initialDelayMs, respectRetryAfter? }` | —        | —                           | Opt-in. When set, an HTTP 429 is retried with exponential backoff (`maxRetries` 1–10, `initialDelayMs` 100–60 000), using the provider's `Retry-After` header unless `respectRetryAfter: false`; `aiMeta.retryCount` reports the retries used. A provider `Retry-After` above 300 s fails the step instead of waiting. Without the field a 429 fails immediately. Only 429 is retried. |

### Output (`AiNodeOutput`)

- `content` — the model's text response.
- `aiMeta.inputTokens` / `outputTokens` / `totalTokens` — normalized from OpenAI's `usage.prompt_tokens` / `usage.completion_tokens` / `usage.total_tokens` (used as-is, not recomputed).
- `aiMeta.modelUsed` — the exact model OpenAI served (may differ from the configured alias).
- `aiMeta.providerUrlUsed`, `latencyMs`, `retryCount` (`0` unless `rateLimitPolicy` retried a 429), `fallbackUsed` (always `false` in v1), `completionReason` (always `'success'` in v1).

## EmbeddingNode

### Usage

```yaml
steps:
  - name: embed-query
    uses: '@cognipipe/node-openai-embedding'
    config:
      model: text-embedding-3-small
      input: 'Search query text'
      apiKeyEnv: OPENAI_API_KEY
```

Downstream steps can read the result via:

```yaml
embedding: '{{ steps.embed-query.output.embedding }}'
tokens: '{{ steps.embed-query.output.aiMeta.totalTokens }}'
model: '{{ steps.embed-query.output.aiMeta.modelUsed }}'
```

### Config

| Field             | Type                                                   | Required | Default                     | Notes                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------ | -------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`           | `'text-embedding-3-small' \| 'text-embedding-3-large'` | ✅       | —                           | Passed verbatim to the Embeddings API.                                                                                                                                                                                                                                                                                                                                                 |
| `input`           | `string`                                               | ✅       | —                           | Text to embed. Must be non-empty.                                                                                                                                                                                                                                                                                                                                                      |
| `apiKeyEnv`       | `string`                                               | —        | `'OPENAI_API_KEY'`          | **Name** of the env var holding your OpenAI API key. The node reads `process.env[apiKeyEnv]` — never put a raw key in config.                                                                                                                                                                                                                                                          |
| `provider`        | `string`                                               | —        | `'openai'`                  | Logging/labeling only. Never branched on.                                                                                                                                                                                                                                                                                                                                              |
| `baseUrl`         | `string` (URL)                                         | —        | `https://api.openai.com/v1` | Override for compatible gateways. **Must be `https://`** to prevent sending the API key in cleartext. Insecure local gateways are not supported in v1. A URL containing `user:password@` is rejected.                                                                                                                                                                                  |
| `capabilities`    | `AiProviderCapability[]`                               | —        | —                           | Inherited from `AiProviderConfig`. Accepted by the shared type; this node doesn't yet gate behavior on it.                                                                                                                                                                                                                                                                             |
| `rateLimitPolicy` | `{ maxRetries, initialDelayMs, respectRetryAfter? }`   | —        | —                           | Opt-in. When set, an HTTP 429 is retried with exponential backoff (`maxRetries` 1–10, `initialDelayMs` 100–60 000), using the provider's `Retry-After` header unless `respectRetryAfter: false`; `aiMeta.retryCount` reports the retries used. A provider `Retry-After` above 300 s fails the step instead of waiting. Without the field a 429 fails immediately. Only 429 is retried. |

### Output (`EmbeddingNodeOutput`)

- `content` — intentionally `undefined`. Embedding vectors are not text content.
- `embedding` — the embedding vector from `data[0].embedding`; length depends on the configured model.
- `aiMeta.inputTokens` — normalized from OpenAI's `usage.prompt_tokens`.
- `aiMeta.outputTokens` — always `0`; embeddings do not have output tokens.
- `aiMeta.totalTokens` — equals `inputTokens` for embeddings.
- `aiMeta.modelUsed` — the exact model OpenAI served (may differ from the configured alias).
- `aiMeta.providerUrlUsed`, `latencyMs`, `retryCount` (`0` unless `rateLimitPolicy` retried a 429), `fallbackUsed` (always `false` in v1), `completionReason` (always `'success'` in v1).

## Errors

- Missing/unset `apiKeyEnv` → `CogniPipeError(NODE_CONFIG_INVALID)`.
- Invalid `model`, empty `prompt` / `input`, or insecure `baseUrl` (not `https://`) → `CogniPipeError(NODE_CONFIG_INVALID)`.
- Non-2xx response from OpenAI → `CogniPipeError(STEP_EXECUTION_FAILED)` (message includes the HTTP status).
- Network failure or request timeout (30s) → `CogniPipeError(STEP_EXECUTION_FAILED)`.
- Malformed response or token count mismatch → `CogniPipeError(STEP_EXECUTION_FAILED)`.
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
