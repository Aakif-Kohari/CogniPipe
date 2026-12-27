/**
 * @module HttpNode
 *
 * Generic HTTP node for CogniPipe workflows.
 * Supports GET, POST, PUT, DELETE, PATCH with configurable headers, body, and timeout.
 * Uses Node.js 22's built-in fetch — no external HTTP library required.
 *
 * Redirects are resolved by this node rather than by fetch, so every hop can be
 * checked before a credential or a request body is forwarded to it.
 */

import type { IExecutionContext, NodeConfig, NodeOutput } from '@cognipipe/types';
import {
  BaseNode,
  CogniNode,
  assertCredentialHostAllowed,
  defineConfig,
  boundedErrorText,
  sanitizeCause,
} from '@cognipipe/sdk';
import {
  CogniPipeError,
  COGNIPIPE_ERROR_CODES,
  OUTCOME_UNKNOWN_CONTEXT_KEY,
  isPreSendFailure,
  isCogniPipeError,
} from '@cognipipe/core';
import { z } from 'zod';

/**
 * Zod schema for HttpNode config.
 * Zod v4 requires TWO type arguments for z.record(): keyType and valueType.
 */
const HttpNodeConfigSchema = z.object({
  /** Target URL — must be a valid http or https URL. */
  url: z
    .string()
    .url('url must be a valid http or https URL')
    .refine(value => /^https?:\/\//i.test(value), {
      message: 'url must use the http or https protocol',
    }),
  /** HTTP method. Defaults to GET when omitted. */
  method: z.enum(['GET', 'POST', 'PUT', 'DELETE', 'PATCH']).default('GET'),
  /** Request headers as key-value string pairs. */
  headers: z.record(z.string(), z.string()).default({}),
  /** Request body as a serialised string. Ignored for GET and DELETE. */
  body: z.string().optional(),
  /** Request timeout in milliseconds. Minimum 100ms, maximum 30,000ms. */
  timeout: z.number().int().min(100).max(30_000).default(30_000),
  /**
   * When true, the output also carries `setCookie`, every Set-Cookie value of the final response.
   * Off by default because cookie values are credentials.
   */
  captureSetCookie: z.boolean().default(false),
});

const HttpNodeConfig = defineConfig(HttpNodeConfigSchema);

/** Maximum redirect hops followed before the step fails. */
const MAX_REDIRECTS = 5;

/** Options shared by every host allow-list check this node makes. */
const HOST_POLICY_OPTIONS = { nodeLabel: 'HttpNode', field: 'url' } as const;

/** Transport headers Node's fetch rejects before sending anything. */
const UNSUPPORTED_HEADERS = new Set(['expect', 'transfer-encoding', 'keep-alive', 'upgrade']);

/** Status codes this node resolves itself instead of letting fetch follow them. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Headers that carry credentials: one predicate for BOTH the cross-origin drop and redaction.
 * Matches Authorization, Cookie, Proxy-Authorization, X-Api-Key, Api-Key, X-Auth-Token,
 * X-Goog-Api-Key, Ocp-Apim-Subscription-Key and similar, but not Idempotency-Key or X-Trace-Id.
 */
const CREDENTIAL_HEADER =
  /(^|-)(authorization|auth|token|secret|password|passwd|cookie|api-?key|subscription-key)(-|$)/i;

/** True when a header name is credential-bearing. */
function isCredentialHeader(name: string): boolean {
  return CREDENTIAL_HEADER.test(name);
}

/** Headers that describe a request body, dropped when a redirect drops the body. */
const BODY_HEADERS = new Set([
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-location',
]);

/** Longest redirect scheme echoed into an error (it comes from the server's Location header). */
const MAX_ECHOED_PROTOCOL_CHARS = 40;

/** Shortest scheme-stripped credential worth redacting on its own (avoids blanking common letters). */
const MIN_BARE_SECRET_CHARS = 8;

/** Shape of the output stored in ExecutionContext after a successful HTTP step. */
export interface HttpNodeOutput extends NodeOutput {
  /** HTTP status code, e.g. 200, 404, 500. */
  status: number;
  /** HTTP status text, e.g. "OK", "Not Found". */
  statusText: string;
  /** true when status is 200–299. */
  ok: boolean;
  /** Response headers as a plain key-value object. `set-cookie` holds at most one cookie. */
  headers: Record<string, string>;
  /**
   * Response body. Parsed as JSON when Content-Type contains "application/json",
   * returned as a raw string otherwise.
   */
  body: unknown;
  /**
   * Every Set-Cookie header value, in order. Present only when `captureSetCookie` is true.
   * These values are credentials — they are stored in the workflow context and printed by `cognipipe run --verbose`.
   * A workflow output or template that uses the whole step result includes them too.
   */
  setCookie?: string[];
}

/** A URL that is safe to echo: a query string (which can carry a token) is never shown. */
function displayUrl(raw: string, parsed: URL): string {
  return parsed.search === '' && parsed.hash === ''
    ? raw
    : `${parsed.origin}${parsed.pathname}?[redacted]`;
}

/** True when `status` is a redirect this node resolves manually. */
function isRedirect(status: number): boolean {
  return REDIRECT_STATUSES.has(status);
}

/** Drops credential-bearing headers, case-insensitively, before a cross-origin hop. */
function withoutCredentialHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !isCredentialHeader(name)));
}

/** Drops body-describing headers, case-insensitively, once a redirect has turned a write into GET. */
function withoutBodyHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !BODY_HEADERS.has(name.toLowerCase())),
  );
}

/**
 * Secrets to redact from any echoed error text: each credential header value, plus
 * the part after an auth scheme ("Bearer abc" → "abc"), because a network error may
 * echo only the bare token.
 */
function credentialValues(headers: Record<string, string>): string[] {
  const values: string[] = [];

  for (const [name, rawValue] of Object.entries(headers)) {
    // fetch sends the trimmed value, so that is what a server can echo back.
    const value = rawValue.trim();
    if (!isCredentialHeader(name) || value.length === 0) {
      continue;
    }
    values.push(value);

    const spaceIndex = value.indexOf(' ');
    if (spaceIndex > 0) {
      const bare = value.slice(spaceIndex + 1).trim();
      if (bare.length >= MIN_BARE_SECRET_CHARS) {
        values.push(bare);
      }
    }
  }

  return values;
}

/** Discards a redirect response body so a stalled stream cannot outlive the step. */
function discardBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // An already-consumed or mocked stream can throw here; there is nothing to recover.
  }
}

/**
 * Generic HTTP node for CogniPipe workflows.
 * Supports GET, POST, PUT, DELETE, and PATCH with configurable headers,
 * body, and timeout. Uses Node.js 22's built-in fetch — no external library.
 *
 * Redirect policy (max 5 hops, one shared timeout across all of them):
 * - a hop that downgrades `https:` to `http:` is refused;
 * - a hop to any non-http(s) protocol is refused;
 * - `Authorization`, `Cookie`, `Proxy-Authorization` and `X-Api-Key` are dropped
 *   as soon as a hop leaves the origin of the configured `url`;
 * - `303` (and `301`/`302` after a `POST`) become `GET` with no body or body headers, while
 *   `307`/`308`, and `301`/`302` after `PUT`/`PATCH`/`DELETE`, preserve the method and body;
 * - when the operator sets `COGNIPIPE_ALLOWED_HOSTS`, a hop to a host outside it is refused.
 *
 * Host allow-list: unset or blank means no restriction. When set (comma-separated; `*.example.com`
 * matches subdomains only), a `url` whose host is not listed fails with `NODE_CONFIG_INVALID`
 * before anything is sent.
 *
 * Outcome unknown: a POST, PUT, PATCH or DELETE that fails after the request was sent (timeout,
 * dropped connection, unreadable response) carries `context.outcomeUnknown: true` because the
 * server may have acted; re-running the step can repeat the write.
 *
 * Cookies: `captureSetCookie: true` adds `setCookie` to the output with every Set-Cookie value of the
 * final response (cookies set by intermediate redirect hops are not collected).
 *
 * @example
 * ```yaml
 * steps:
 *   - name: fetch-data
 *     uses: '@cognipipe/node-http'
 *     config:
 *       url: 'https://api.example.com/data'
 *       method: GET
 *       timeout: 10000
 * ```
 */
@CogniNode({ type: '@cognipipe/node-http', version: '1.0.0' })
export class HttpNode extends BaseNode {
  async execute(config: NodeConfig, _ctx: IExecutionContext): Promise<HttpNodeOutput> {
    const { url, method, headers, body, timeout, captureSetCookie } = HttpNodeConfig.parse(config);

    // The policy comes from the operator's environment (COGNIPIPE_ALLOWED_HOSTS), not from the
    // workflow file. Checked before anything is sent; every redirect hop is checked again below.
    assertCredentialHostAllowed(url, HOST_POLICY_OPTIONS);

    const secrets = credentialValues(headers);

    // Rejected BEFORE anything is dispatched, so these config errors are never reported as an
    // unknown-outcome write. The values are deliberately not echoed: they can hold a secret.
    const initial = new URL(url);
    if (initial.username !== '' || initial.password !== '') {
      throw new CogniPipeError(
        'HttpNode url must not contain a username or password. Send credentials in the Authorization header instead.',
        { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID },
      );
    }
    try {
      new Headers(headers);
    } catch {
      throw new CogniPipeError(
        'HttpNode headers contain an invalid header name or value (for example a newline or a non-Latin1 character). The value is not echoed.',
        { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID },
      );
    }

    // fetch refuses these while building the request. Rejecting them here keeps a request that was
    // never sent from being reported as an unknown-outcome write.
    for (const [name, value] of Object.entries(headers)) {
      const header = name.toLowerCase();
      const badConnection =
        header === 'connection' && !['close', 'keep-alive'].includes(value.trim().toLowerCase());
      if (UNSUPPORTED_HEADERS.has(header) || badConnection) {
        throw new CogniPipeError(
          `HttpNode does not support the "${header}" header value that was configured. Remove it.`,
          { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID },
        );
      }
    }

    const shownUrl = displayUrl(url, initial);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    // True while the request in flight, or the response being read, belongs to a write: from
    // the moment fetch() is called the server may act, even if no response ever arrives.
    let writeDispatched = false;

    // True once the server has answered with a 4xx: a definite rejection, so a body that then fails
    // to decode (e.g. a 429 labelled JSON that is not) must not be reported as an unknown outcome.
    let rejectedByServer = false;

    // Sticky: an earlier hop's write was answered in a way that means the server processed it
    // (303, or a 301/302 followed as GET). Nothing that happens later can undo that.
    let writeProcessed = false;

    try {
      const initialOrigin = initial.origin;

      // The first hop uses the configured string verbatim; only later hops use
      // the normalised URL, so the request the user asked for is the request sent.
      let requestUrl = url;
      let requestProtocol = initial.protocol;
      let requestMethod: string = method;
      let requestHeaders: Record<string, string> = { ...headers };
      let requestBody = method === 'GET' || method === 'DELETE' ? undefined : body;

      let response: Response | undefined;

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        writeDispatched = requestMethod !== 'GET';

        const init: RequestInit = {
          method: requestMethod,
          headers: requestHeaders,
          signal: controller.signal,
          redirect: 'manual',
        };
        if (requestBody !== undefined) {
          init.body = requestBody;
        }

        const received = await fetch(requestUrl, init);

        if (!isRedirect(received.status)) {
          response = received;
          break;
        }

        discardBody(received);
        // 303 means "done, fetch the result elsewhere".
        writeProcessed ||= received.status === 303 && writeDispatched;

        if (hop === MAX_REDIRECTS) {
          throw new CogniPipeError(
            `HTTP request to "${shownUrl}" exceeded ${MAX_REDIRECTS} redirects. Check the target for a redirect loop.`,
            {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: { url: shownUrl, method, maxRedirects: MAX_REDIRECTS },
            },
          );
        }

        const location = received.headers.get('location');
        if (location === null || location.trim() === '') {
          throw new CogniPipeError(
            `HTTP request to "${shownUrl}" received a ${received.status} response with no Location header.`,
            {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: { url: shownUrl, method, status: received.status },
            },
          );
        }

        let next: URL;
        try {
          next = new URL(location, requestUrl);
        } catch {
          throw new CogniPipeError(
            `HTTP request to "${shownUrl}" received a ${received.status} response with an unparseable Location header.`,
            {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: { url: shownUrl, method, status: received.status },
            },
          );
        }

        if (next.username !== '' || next.password !== '') {
          throw new CogniPipeError(
            `HTTP request to "${shownUrl}" was redirected to a URL containing credentials. Refusing to follow it.`,
            {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: { url: shownUrl, method, status: received.status },
            },
          );
        }

        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          // The scheme comes from the server's Location header, so it is bounded and redacted too.
          const protocol = boundedErrorText(next.protocol, secrets, MAX_ECHOED_PROTOCOL_CHARS);
          throw new CogniPipeError(
            `HTTP request to "${shownUrl}" was redirected to the unsupported protocol "${protocol}". Only http and https redirects are followed.`,
            {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: { url: shownUrl, method, protocol },
            },
          );
        }

        if (requestProtocol === 'https:' && next.protocol === 'http:') {
          throw new CogniPipeError(
            `HTTP request to "${shownUrl}" was redirected from https to http. Refusing to send the request in cleartext.`,
            {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: { url: shownUrl, method },
            },
          );
        }

        try {
          assertCredentialHostAllowed(next, HOST_POLICY_OPTIONS);
        } catch (policyError) {
          // assertCredentialHostAllowed only ever throws a CogniPipeError, so `message` is set.
          throw new CogniPipeError(
            `HTTP request to "${shownUrl}" was redirected to a host that is not allowed: ${(policyError as Error).message}`,
            {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: { url: shownUrl, method },
            },
          );
        }

        if (next.origin !== initialOrigin) {
          requestHeaders = withoutCredentialHeaders(requestHeaders);
        }

        // As in the Fetch standard: 303 turns any write into GET, 301/302 only turn POST into GET.
        if (
          (received.status === 303 && requestMethod !== 'GET') ||
          ((received.status === 301 || received.status === 302) && requestMethod === 'POST')
        ) {
          writeProcessed = true;
          requestHeaders = withoutBodyHeaders(requestHeaders);
          requestMethod = 'GET';
          requestBody = undefined;
        }

        requestUrl = next.toString();
        requestProtocol = next.protocol;
      }

      // istanbul ignore next -- the loop either assigns a response or throws
      if (response === undefined) {
        throw new CogniPipeError(`HTTP request to "${shownUrl}" did not produce a response.`, {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          context: { url: shownUrl, method },
        });
      }

      rejectedByServer = response.status >= 400 && response.status < 500;

      const contentType = response.headers.get('content-type') ?? '';
      const parsedBody: unknown = contentType.includes('application/json')
        ? await response.json()
        : await response.text();

      const output: HttpNodeOutput = {
        status: response.status,
        statusText: response.statusText,
        ok: response.ok,
        headers: Object.fromEntries(response.headers.entries()),
        body: parsedBody,
      };

      // Added only on request, so the key is absent (not `undefined`) by default.
      if (captureSetCookie) {
        output.setCookie = response.headers.getSetCookie();
      }

      return output;
    } catch (err) {
      // Only for a write whose request went out: the server may have acted even though no usable
      // response came back. (A redirect-policy refusal below is not flagged: the server did answer.)
      const unknownOutcome =
        writeProcessed || (writeDispatched && !rejectedByServer && !isPreSendFailure(err))
          ? { [OUTCOME_UNKNOWN_CONTEXT_KEY]: true }
          : {};

      // AbortController fires a DOMException with name 'AbortError' on timeout
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new CogniPipeError(`HTTP request to "${shownUrl}" timed out after ${timeout}ms.`, {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          context: { url: shownUrl, method, timeout, ...unknownOutcome },
        });
      }

      // Redirect-policy errors already carry a bounded, secret-free message.
      if (isCogniPipeError(err)) {
        if (!writeProcessed) {
          throw err;
        }
        throw new CogniPipeError(err.message, {
          code: err.code,
          context: { ...err.context, ...unknownOutcome },
        });
      }

      // Parser text quotes the body, which can hold part of a credential.
      if ((Object(err) as { name?: unknown }).name === 'SyntaxError') {
        throw new CogniPipeError(
          `HTTP request to "${shownUrl}" returned a body that could not be parsed as JSON.`,
          {
            code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
            context: { url: shownUrl, method, ...unknownOutcome },
            cause: Object.assign(new Error('Response body was not valid JSON.'), {
              name: 'SyntaxError',
            }),
          },
        );
      }

      throw new CogniPipeError(
        `HTTP request to "${shownUrl}" failed: ${boundedErrorText(
          err instanceof Error ? err.message : String(err),
          secrets,
        )}`,
        {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          context: { url: shownUrl, method, ...unknownOutcome },
          cause: sanitizeCause(err, secrets),
        },
      );
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
