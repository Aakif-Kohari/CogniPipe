# @cognipipe/node-http

Generic HTTP request node for CogniPipe workflows. Supports GET, POST, PUT, DELETE, and PATCH with configurable headers, body, and timeout.

Uses Node.js 22's built-in `fetch` — no external HTTP library required.

## Installation

```bash
pnpm add @cognipipe/node-http
```

## Usage

Add an HTTP step to your workflow:

```yaml
steps:
  - name: get-token
    uses: '@cognipipe/node-http'
    config:
      url: 'https://api.example.com/auth/token'
      method: POST

  - name: create-post
    uses: '@cognipipe/node-http'
    dependsOn: ['get-token']
    config:
      url: 'https://api.example.com/posts'
      method: POST
      headers:
        Content-Type: 'application/json'
        Authorization: 'Bearer {{ steps.get-token.output.body.token }}'
      body: '{"title":"Hello","content":"World"}'
      timeout: 15000
```

> **Note:** `node-http` does not currently read environment variables directly.
> If you need to inject a secret, either interpolate it from an upstream step's
> output (as shown above), or wait for a future node/feature that supports
> reading `process.env` directly (see `AiProviderConfig.apiKeyEnv` for the
> pattern used by AI provider nodes).

## Configuration

| Option             | Type                                              | Default  | Description                                          |
| ------------------ | ------------------------------------------------- | -------- | ---------------------------------------------------- |
| `url`              | `string`                                          | required | Target HTTP or HTTPS URL.                            |
| `method`           | `'GET' \| 'POST' \| 'PUT' \| 'DELETE' \| 'PATCH'` | `'GET'`  | HTTP method.                                         |
| `headers`          | `Record<string, string>`                          | `{}`     | Request headers.                                     |
| `body`             | `string`                                          | none     | Request body. Ignored for GET and DELETE.            |
| `timeout`          | `number`                                          | `30000`  | Timeout in milliseconds (100 to 30,000).             |
| `captureSetCookie` | `boolean`                                         | `false`  | Also return every `Set-Cookie` value in `setCookie`. |

### `url` (required)

**Type:** `string`

The target URL. Must be a valid HTTP or HTTPS URL.

```yaml
config:
  url: 'https://api.example.com/data'
```

### `method` (optional)

**Type:** `'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'`

**Default:** `'GET'`

HTTP method for the request.

```yaml
config:
  method: POST
```

### `headers` (optional)

**Type:** `Record<string, string>`

**Default:** `{}`

Request headers as key-value pairs. Supports interpolation with `{{ }}` syntax.

```yaml
config:
  headers:
    Authorization: 'Bearer {{ steps.get-token.output.body.token }}'
    Content-Type: 'application/json'
    X-Custom-Header: 'custom-value'
```

### `body` (optional)

**Type:** `string`

Request body. Ignored for GET and DELETE requests. Supports interpolation.

_(Note: `<step>` must be listed in `dependsOn` if referencing its output)._

```yaml
config:
  method: POST
  body: '{"name":"{{ steps.get-token.output.body.name }}","active":true}'
```

### `timeout` (optional)

**Type:** `number`

**Default:** `30000`

Request timeout in milliseconds. Must be between 100 and 30,000.
The timeout is one budget shared across every redirect hop, not per hop.

```yaml
config:
  timeout: 10000
```

### `captureSetCookie` (optional)

**Type:** `boolean`

**Default:** `false`

When `true`, the output gains `setCookie`: every `Set-Cookie` header value of the final response, in order, or `[]` when there are none. When `false`, the output has no `setCookie` key.

```yaml
config:
  url: 'https://api.example.com/login'
  method: POST
  captureSetCookie: true
```

> **Warning: cookie values are secrets.** They often hold session tokens. A step's output is stored in the workflow context, and `cognipipe run --verbose` prints it. Anything that uses the whole result also includes every captured cookie: a workflow `outputs:` entry such as `from: steps.login.output` is printed even without `--verbose` and saved by `--output-file`, and `{{ steps.login.output }}` copies it into a later step. Enable this only when a later step needs the cookies, and export single fields, such as `steps.login.output.status`. Check existing `outputs:` entries and templates before you turn it on.

To send a cookie back, pick it by position in a later step's `Cookie` header:

```yaml
- name: profile
  uses: '@cognipipe/node-http'
  dependsOn: ['login']
  config:
    url: 'https://api.example.com/me'
    headers:
      Cookie: '{{ steps.login.output.setCookie[0] }}'
```

- Each entry is the full `Set-Cookie` value, so attributes such as `Path=/` are sent too. Most servers ignore them.
- The order is the server's. Check which position holds the cookie you need.
- `{{ steps.login.output.setCookie }}` without a position inserts a JSON array, which is not a valid `Cookie` header.
- If there is no cookie at that position, the step fails before sending anything.
- After a redirect, the cookies come from the final response, which may be a different host from `url`.

This option does not change `headers`. A response with a single cookie already exposes it as `headers['set-cookie']` in the output, even when `captureSetCookie` is `false`.

Cookies set by an intermediate redirect response (for example a login that answers `302` with `Set-Cookie`) are not collected. Only the final response is read.

## Redirects

`node-http` resolves redirects itself (`redirect: 'manual'`) so every hop can be checked before a credential or a request body is forwarded to it. `fetch`'s default unconditional following is **not** used.

| Rule                       | Behaviour                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hop limit                  | At most **5** redirects. The 6th fails with `STEP_EXECUTION_FAILED`.                                                                                                                                                                              |
| Protocol downgrade         | An `https:` → `http:` hop is **refused**; the request is never sent in cleartext.                                                                                                                                                                 |
| Non-http(s) protocol       | A hop to `ftp:`, `file:`, `data:`, … is **refused**.                                                                                                                                                                                              |
| Cross-origin credentials   | Every credential-style header (`Authorization`, `Cookie`, `Proxy-Authorization`, `X-Api-Key`, `Api-Key`, `X-Auth-Token`, `X-Goog-Api-Key`, `Ocp-Apim-Subscription-Key`, …) is dropped as soon as a hop leaves the origin of the configured `url`. |
| `303`                      | Becomes `GET`, body dropped (RFC 9110).                                                                                                                                                                                                           |
| `301` / `302`              | `POST` becomes `GET`, body dropped. `GET`, `PUT`, `PATCH` and `DELETE` are preserved.                                                                                                                                                             |
| `307` / `308`              | Method and body preserved.                                                                                                                                                                                                                        |
| Missing / invalid Location | Fails with `STEP_EXECUTION_FAILED`.                                                                                                                                                                                                               |

Cross-origin **https** redirects are still followed — only the credential headers are removed. If a second origin genuinely needs credentials, add an explicit second step targeting it. A `307` or `308` also replays the request body to the new origin, so do not send a secret in the body to a URL that could redirect elsewhere; restrict destinations with the host allow-list below.

## Host allow-list (opt-in)

Set `COGNIPIPE_ALLOWED_HOSTS` to a comma-separated list of hosts in the environment that runs `cognipipe`, and the node refuses to send a request, or to follow a redirect, to any host that is not on it. A leading `*.` (for example `*.example.com`) matches subdomains only, not the bare domain. The policy comes from the process environment, never from the workflow file, so an untrusted workflow cannot widen it. Unset or blank means no restriction, which is the behaviour before this option existed.

A `url` outside the list fails with `NODE_CONFIG_INVALID` before anything is sent. A redirect outside the list fails with `STEP_EXECUTION_FAILED`.

## Output

The node returns an object with the following shape:

```typescript
interface HttpNodeOutput {
  /** HTTP status code (e.g., 200, 404, 500) */
  status: number;

  /** HTTP status text (e.g., "OK", "Not Found") */
  statusText: string;

  /** true if status is 200–299, false otherwise */
  ok: boolean;

  /** Response headers as Record<string, string> */
  headers: Record<string, string>;

  /**
   * Response body.
   * Parsed as JSON if Content-Type includes "application/json",
   * otherwise returned as a string.
   */
  body: unknown;

  /** Every Set-Cookie value, in order. Present only when `captureSetCookie` is true. */
  setCookie?: string[];
}
```

> **`headers['set-cookie']` holds at most one cookie.** `headers` is a plain object, so when a response sends several `Set-Cookie` headers only the last one survives. Use `captureSetCookie: true` and read `setCookie` to get all of them reliably.

### Example Usage

Reference the output in downstream steps:

```yaml
steps:
  - name: fetch-data
    uses: '@cognipipe/node-http'
    config:
      url: 'https://api.example.com/data'

  - name: report-status
    uses: '@cognipipe/node-http'
    dependsOn: ['fetch-data']
    config:
      url: 'https://api.example.com/log'
      method: POST
      body: '{"status": "{{ steps.fetch-data.output.status }}"}'
```

## Error Handling

- Invalid configuration throws `CogniPipeError` with code `NODE_CONFIG_INVALID`.
- Network failures, timeouts, and other execution errors throw `CogniPipeError` with code `STEP_EXECUTION_FAILED`.

All execution errors include the target URL and method in the error context for debugging.

A `POST`, `PUT`, `PATCH` or `DELETE` that fails **after the request was sent** (timeout, dropped connection, a response whose body cannot be read) carries `context.outcomeUnknown: true`: the server may have acted even though no usable response arrived. Check the target before re-running the step, or the retry may repeat the write. `GET` is never flagged, and neither is a refused redirect (the server did answer).

Error text is bounded and redacted: before a network error message reaches the error message or `.cause`, the values of your credential-style headers (the same pattern as the redirect rule above, including the bare token after a scheme such as `Bearer` when it is at least 8 characters) are replaced with `[redacted]`, then the text is cut to 500 characters. The `.cause` is a fresh `Error`; the original is never re-attached.

A `url` containing `user:password@`, an invalid header name or value, and a redirect `Location` containing credentials are all rejected before anything is sent (and never flagged `outcomeUnknown`); the value is not echoed. A URL echoed in an error message or context has its query string replaced with `?[redacted]`, so a token in the query is not leaked; headers remain the right place for credentials.

To make the engine refuse to repeat a possibly-completed write, set `retry: { attempts: N, delayMs: …, onUnknownOutcome: stop }` on the step.

## Notes

- **No external dependencies:** Uses Node.js 22's built-in `fetch`.
- **Timeout safety:** Uses `AbortController` to cancel hung requests.
- **Content-type aware:** Automatically parses JSON responses based on Content-Type header.
- **Headers safety:** GET and DELETE requests never include a body, even if configured.
- **Redirect safety:** https downgrades are refused and credential headers never leave the configured origin — see [Redirects](#redirects).
- **Destination control:** `COGNIPIPE_ALLOWED_HOSTS` limits which hosts a request or redirect may reach — see [Host allow-list](#host-allow-list-opt-in).
