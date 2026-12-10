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

### `captureSetCookie` (optional)

**Type:** `boolean`

**Default:** `false`

When enabled, the output includes `setCookie: string[]` with every `Set-Cookie`
response header value in its original order. When disabled, the `setCookie`
output key is omitted and existing output remains unchanged.

The ordinary `headers` object is unchanged. It is not a reliable way to read
multiple `Set-Cookie` values because duplicate headers are collapsed when
converted to a plain object.

**Security:** Cookie values commonly contain session credentials. Enable this
option only when the workflow needs them, and treat the resulting values as
secrets. Workflow output may be retained in execution context or shown by
verbose logging; do not enable capture in workflows whose output is exposed to
untrusted users.

```yaml
config:
  captureSetCookie: true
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

```yaml
config:
  timeout: 10000
```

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

  /** All Set-Cookie values, present only when captureSetCookie is true */
  setCookie?: string[];

  /**
   * Response body.
   * Parsed as JSON if Content-Type includes "application/json",
   * otherwise returned as a string.
   */
  body: unknown;
}
```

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

## Notes

- **No external dependencies:** Uses Node.js 22's built-in `fetch`.
- **Timeout safety:** Uses `AbortController` to cancel hung requests.
- **Content-type aware:** Automatically parses JSON responses based on Content-Type header.
- **Opt-in cookie capture:** Captures all `Set-Cookie` values only when explicitly enabled; treat them as secrets.
- **Headers safety:** GET and DELETE requests never include a body, even if configured.
