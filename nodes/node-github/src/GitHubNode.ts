/**
 * @module GitHubNode
 *
 * GitHub node for CogniPipe workflows. Lists issues, reads a pull request, posts a
 * comment, and creates or closes an issue through the GitHub REST API.
 * Uses Node.js 22's built-in fetch — no Octokit dependency.
 */

import {
  BaseNode,
  CogniNode,
  RateLimitError,
  RateLimitPolicySchema,
  RetryManager,
  assertCredentialEnvAllowed,
  assertCredentialHostAllowed,
  defineConfig,
} from '@cognipipe/sdk';
import type { IExecutionContext, NodeConfig, NodeOutput } from '@cognipipe/types';
import {
  CogniPipeError,
  isCogniPipeError,
  COGNIPIPE_ERROR_CODES,
  OUTCOME_UNKNOWN_CONTEXT_KEY,
  isPreSendFailure,
  boundedErrorText,
  sanitizeCause,
} from '@cognipipe/core';
import { URL, URLSearchParams } from 'node:url';
import { z } from 'zod';

/**
 * `owner/name`. The character class is deliberately narrower than "anything but a
 * slash" because the value is placed into the URL path; see the `.`/`..` refinement
 * on `repo` below for the part a character class alone cannot express.
 */
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Fields shared by every action. Spread into each action's schema. */
const sharedFields = {
  /** NAME of the environment variable holding the token — the token itself is never accepted in config. */
  tokenEnv: z.string().min(1).default('GITHUB_TOKEN'),
  /**
   * `owner/name`. Neither segment may be `.` or `..`: both match the character
   * class, and a `..` segment would let the request escape `/repos/` once URL
   * path normalization collapses it.
   */
  repo: z
    .string()
    .regex(REPO_PATTERN, 'repo must be "owner/name" using only letters, digits, "_", "." and "-"')
    .refine(value => !value.split('/').some(segment => segment === '.' || segment === '..'), {
      message: 'repo owner and name must not be "." or ".."',
    }),
  /** GitHub API base URL for GitHub Enterprise Server. Must be https. Defaults to `https://api.github.com`. */
  baseUrl: z.string().url().optional(),
  /** Opt-in: retry HTTP 429 (and 403 secondary-limit) responses with backoff. Omit to fail on the first one. */
  rateLimitPolicy: RateLimitPolicySchema.optional(),
};

/** Config for the `list-issues` action. */
const ListIssuesSchema = z.object({
  action: z.literal('list-issues'),
  ...sharedFields,
  state: z.enum(['open', 'closed', 'all']).default('open'),
  labels: z.array(z.string().min(1)).optional(),
  /** GitHub caps `per_page` at 100. */
  perPage: z.number().int().min(1).max(100).default(30),
  page: z.number().int().min(1).default(1),
});

/** Config for the `get-pr` action. */
const GetPrSchema = z.object({
  action: z.literal('get-pr'),
  ...sharedFields,
  number: z.number().int().positive(),
});

/** Config for the `create-comment` action. Works for issues and pull requests alike. */
const CreateCommentSchema = z.object({
  action: z.literal('create-comment'),
  ...sharedFields,
  issueNumber: z.number().int().positive(),
  /** GitHub rejects comment bodies longer than 65 536 characters. */
  body: z.string().min(1).max(65_536),
});

/** Config for the `create-issue` action. */
const CreateIssueSchema = z.object({
  action: z.literal('create-issue'),
  ...sharedFields,
  /** GitHub rejects issue titles longer than 256 characters. */
  title: z.string().min(1).max(256),
  /** GitHub rejects issue bodies longer than 65 536 characters. */
  body: z.string().max(65_536).optional(),
  labels: z.array(z.string().min(1)).optional(),
  /** GitHub accepts at most 10 assignees. */
  assignees: z.array(z.string().min(1)).max(10).optional(),
});

/** Config for the `close-issue` action. Also closes a pull request when given its number. */
const CloseIssueSchema = z.object({
  action: z.literal('close-issue'),
  ...sharedFields,
  issueNumber: z.number().int().positive(),
  reason: z.enum(['completed', 'not_planned']).default('completed'),
});

/**
 * Config schema: an `action`-keyed discriminated union. `action` is required —
 * there is no default — so a typo fails here instead of silently doing something else.
 */
const GitHubConfigParser = defineConfig(
  z.discriminatedUnion(
    'action',
    [ListIssuesSchema, GetPrSchema, CreateCommentSchema, CreateIssueSchema, CloseIssueSchema],
    {
      error:
        'action is required and must be one of "list-issues", "get-pr", "create-comment", "create-issue" or "close-issue"',
    },
  ),
);

/** Validated `list-issues` config, with defaults applied. */
type ListIssuesConfig = z.output<typeof ListIssuesSchema>;

/** Validated `get-pr` config. */
type GetPrConfig = z.output<typeof GetPrSchema>;

/** Validated `create-comment` config. */
type CreateCommentConfig = z.output<typeof CreateCommentSchema>;

/** Validated `create-issue` config. */
type CreateIssueConfig = z.output<typeof CreateIssueSchema>;

/** Validated `close-issue` config, with the default `reason` applied. */
type CloseIssueConfig = z.output<typeof CloseIssueSchema>;

/**
 * Config accepted by {@link GitHubNode}: one shape per `action`. Defaulted fields
 * (`tokenEnv`, `state`, `perPage`, `page`, `reason`) may be omitted.
 */
export type GitHubConfig =
  | z.input<typeof ListIssuesSchema>
  | z.input<typeof GetPrSchema>
  | z.input<typeof CreateCommentSchema>
  | z.input<typeof CreateIssueSchema>
  | z.input<typeof CloseIssueSchema>;

/** One issue, normalized from GitHub's snake_case payload. */
export interface GitHubIssueSummary {
  /** Issue number within the repository. */
  number: number;
  /** Issue title. */
  title: string;
  /** `'open'` or `'closed'`. */
  state: string;
  /** Browser URL (GitHub's `html_url`), not the API URL. */
  url: string;
  /** Login of the author, or `'ghost'` when the account has been deleted. */
  author: string;
  /** Label names. */
  labels: string[];
  /** ISO 8601 timestamp. */
  createdAt: string;
  /** ISO 8601 timestamp. */
  updatedAt: string;
  /** Markdown body, or `null` when the issue has none. */
  body: string | null;
}

/** One pull request, normalized from GitHub's snake_case payload. */
export interface GitHubPullRequestSummary {
  /** Pull request number within the repository. */
  number: number;
  /** Pull request title. */
  title: string;
  /** `'open'` or `'closed'`. A merged pull request is `'closed'` with `merged: true`. */
  state: string;
  /** Whether the pull request is still a draft. */
  draft: boolean;
  /** Whether the pull request has been merged. */
  merged: boolean;
  /** Login of the author, or `'ghost'` when the account has been deleted. */
  author: string;
  /** Browser URL (GitHub's `html_url`), not the API URL. */
  url: string;
  /** Markdown body, or `null` when the pull request has none. */
  body: string | null;
  /** Branch the pull request merges into. */
  baseRef: string;
  /** Branch the pull request comes from. */
  headRef: string;
  /** Lines added. */
  additions: number;
  /** Lines deleted. */
  deletions: number;
  /** Number of files changed. */
  changedFiles: number;
  /** ISO 8601 timestamp. */
  createdAt: string;
  /** ISO 8601 timestamp. */
  updatedAt: string;
}

/** Output of the `list-issues` action. */
export interface GitHubListIssuesOutput extends NodeOutput {
  /** Echoes the action that produced this output. */
  action: 'list-issues';
  /** Issues on the requested page, with pull requests filtered out. */
  issues: GitHubIssueSummary[];
  /** Number of issues AFTER pull requests were filtered out. */
  count: number;
  /**
   * One line per issue — `#<number> [<state>] <title>` — joined by `\n`; an empty
   * string when there are none. `{{ }}` interpolation converts values with `String()`,
   * so `{{ steps.<name>.output.issues }}` would inject the whole JSON array into a
   * prompt. Interpolate this field for the compact form.
   */
  text: string;
}

/** Output of the `get-pr` action. */
export interface GitHubGetPrOutput extends NodeOutput {
  /** Echoes the action that produced this output. */
  action: 'get-pr';
  /** The pull request. */
  pullRequest: GitHubPullRequestSummary;
}

/** Output of the `create-comment` action. */
export interface GitHubCreateCommentOutput extends NodeOutput {
  /** Echoes the action that produced this output. */
  action: 'create-comment';
  /** ID of the new comment. */
  id: number;
  /** Browser URL (GitHub's `html_url`) of the new comment. */
  url: string;
  /** ISO 8601 timestamp. */
  createdAt: string;
}

/** Output of the `create-issue` action. */
export interface GitHubCreateIssueOutput extends NodeOutput {
  /** Echoes the action that produced this output. */
  action: 'create-issue';
  /** Number of the new issue within the repository. */
  number: number;
  /** Browser URL (GitHub's `html_url`) of the new issue. */
  url: string;
  /** Title of the new issue, as GitHub stored it. */
  title: string;
  /** `'open'` for a freshly created issue. */
  state: string;
}

/** Output of the `close-issue` action. */
export interface GitHubCloseIssueOutput extends NodeOutput {
  /** Echoes the action that produced this output. */
  action: 'close-issue';
  /** Number of the issue (or pull request) that was closed. */
  number: number;
  /** Browser URL (GitHub's `html_url`) of the issue or pull request. */
  url: string;
  /** `'closed'` after a successful close. */
  state: string;
}

/** Everything {@link GitHubNode} can return, discriminated on `action`. */
export type GitHubNodeOutput =
  | GitHubListIssuesOutput
  | GitHubGetPrOutput
  | GitHubCreateCommentOutput
  | GitHubCreateIssueOutput
  | GitHubCloseIssueOutput;

const DEFAULT_BASE_URL = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
// GitHub rejects any request that has no User-Agent header.
const USER_AGENT = 'cognipipe-node-github';
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;

/**
 * Prepares text that came from outside this process (a response body, a network
 * error) for an error message: removes the token should an intermediary have
 * echoed it back, then bounds the length so a large body can't flood logs.
 */
function toErrorText(text: string, token: string): string {
  return boundedErrorText(text, [token]);
}

/** Joins baseUrl + an API path without double slashes. Returns a URL the caller can add a query to. */
function buildApiUrl(baseUrl: string, path: string): URL {
  const url = new URL(baseUrl);
  let pathname = url.pathname;
  while (pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }
  url.pathname = `${pathname}${path}`;
  return url;
}

/** Narrows a parsed JSON value to a plain object, or `null` for anything else (arrays included). */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Error for a success response that lacks a field this node relies on. */
function incompleteResponseError(what: string, mayHaveActed = false): CogniPipeError {
  return new CogniPipeError(
    `GitHub API returned an incomplete response: ${what} is missing required fields.`,
    {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      // GitHub answered with a success status, so a write may well have happened; only the
      // description of the result could not be read.
      context: { expected: what, ...(mayHaveActed ? { [OUTCOME_UNKNOWN_CONTEXT_KEY]: true } : {}) },
    },
  );
}

/** True when `err` is the DOMException `fetch` rejects with after `AbortController.abort()`. */
function isAbortError(err: unknown): err is DOMException {
  return err instanceof DOMException && err.name === 'AbortError';
}

/**
 * Re-creates an HTTP-status error from `buildHttpError` with the outcome-unknown marker set, so a
 * caller can tell that the server may have acted before the failure. Those errors carry no
 * `cause`, so there is none to copy.
 */
function withUnknownOutcome(err: CogniPipeError): CogniPipeError {
  return new CogniPipeError(err.message, {
    code: err.code,
    context: { ...err.context, [OUTCOME_UNKNOWN_CONTEXT_KEY]: true },
  });
}

/**
 * Error for a request that timed out or never produced a usable response. `mayHaveActed` marks
 * the failure with `outcomeUnknown` — the request was sent, so GitHub may have processed it.
 */
function requestFailedError(err: unknown, token: string, mayHaveActed: boolean): CogniPipeError {
  const unknownOutcome = mayHaveActed ? { [OUTCOME_UNKNOWN_CONTEXT_KEY]: true } : {};
  if (isAbortError(err)) {
    // sanitizeCause is duck-typed, so it also handles a DOMException from another realm (Jest's
    // sandbox) and never re-attaches the original object.
    return new CogniPipeError(`GitHub API request timed out after ${DEFAULT_TIMEOUT_MS}ms.`, {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      context: { timeout: DEFAULT_TIMEOUT_MS, ...unknownOutcome },
      cause: sanitizeCause(err, [token]),
    });
  }
  return new CogniPipeError(
    `GitHub API request failed: ${toErrorText(err instanceof Error ? err.message : String(err), token)}`,
    {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      ...(mayHaveActed ? { context: unknownOutcome } : {}),
      cause: sanitizeCause(err, [token]),
    },
  );
}

/** GitHub's own `message` from an error body, or the raw text when the body isn't JSON. */
function describeErrorBody(bodyText: string, token: string): string {
  try {
    const message = asRecord(JSON.parse(bodyText) as unknown)?.message;
    if (typeof message === 'string') {
      return toErrorText(message, token);
    }
  } catch {
    // Not JSON (a proxy's HTML error page, say) — fall through to the raw text.
  }
  return toErrorText(bodyText, token);
}

const UNKNOWN_TIME = 'an unknown time';

/** `Retry-After` in whole seconds (GitHub sends seconds), or undefined when absent or not a positive integer. */
function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (header === null || !/^\d{1,9}$/.test(header)) {
    return undefined;
  }
  const seconds = Number(header);
  return seconds > 0 ? seconds : undefined;
}

/** `x-ratelimit-reset` (epoch seconds) as ISO 8601, or UNKNOWN_TIME when absent, empty or not a valid timestamp. */
function formatRateLimitReset(header: string | null): string {
  // At most 12 digits keeps `seconds * 1000` inside the Date range, so toISOString() cannot throw.
  if (header === null || !/^\d{1,12}$/.test(header)) {
    return UNKNOWN_TIME;
  }
  const seconds = Number(header);
  return seconds > 0 ? new Date(seconds * 1000).toISOString() : UNKNOWN_TIME;
}

/** Maps a non-2xx response to an actionable error. Never includes the token itself. */
function buildHttpError(
  response: Response,
  bodyText: string,
  token: string,
  tokenEnv: string,
  repo: string,
): CogniPipeError {
  const status = response.status;

  if (status === 401) {
    return new CogniPipeError(
      `GitHub rejected the credentials (HTTP 401). Check that environment variable "${tokenEnv}" holds a valid, unexpired token.`,
      { code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED, context: { status, tokenEnv } },
    );
  }

  if (status === 410) {
    return new CogniPipeError(
      `GitHub returned HTTP 410 for "${repo}": issues are disabled for this repository, or the issue or pull request was deleted. Enable issues in the repository settings, or check the issue or pull request number. GitHub's message: ${describeErrorBody(bodyText, token)}`,
      { code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED, context: { status, repo } },
    );
  }

  if (status === 404) {
    return new CogniPipeError(
      `GitHub returned HTTP 404 for "${repo}". Check the repository name and the issue or pull request number. If "${repo}" is private, a 404 can also mean the token in "${tokenEnv}" cannot access it — grant that token access to the repository.`,
      { code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED, context: { status, repo, tokenEnv } },
    );
  }

  if (status === 403 || status === 429) {
    const retryAfter = parseRetryAfterSeconds(response.headers.get('retry-after'));
    const exhausted = response.headers.get('x-ratelimit-remaining') === '0';
    const resetHeader = response.headers.get('x-ratelimit-reset');
    const resetAt = exhausted ? formatRateLimitReset(resetHeader) : UNKNOWN_TIME;

    if (retryAfter !== undefined) {
      // Both deadlines are reported as-is; the host clock is never compared with the
      // server's reset time, so a skewed clock cannot pick the wrong deadline.
      if (resetAt !== UNKNOWN_TIME) {
        return new CogniPipeError(
          `GitHub API rate limit exceeded (HTTP ${status}). Retry-After asks you to wait ${retryAfter} second${retryAfter === 1 ? '' : 's'} and the quota resets at ${resetAt}. Wait for whichever is later before retrying.`,
          {
            code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
            context: { status, retryAfterSeconds: retryAfter, rateLimitResetAt: resetAt },
          },
        );
      }
      return new CogniPipeError(
        `GitHub API rate limit exceeded (HTTP ${status}). GitHub asks you to wait ${retryAfter} second${retryAfter === 1 ? '' : 's'} before retrying (Retry-After header). Reduce request frequency or retry later.`,
        {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          context: { status, retryAfterSeconds: retryAfter },
        },
      );
    }
    if (exhausted && resetAt !== UNKNOWN_TIME) {
      return new CogniPipeError(
        `GitHub API rate limit exceeded (HTTP ${status}). The limit resets at ${resetAt}. Retry after that time, or use a token with a higher limit.`,
        {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          context: { status, rateLimitResetAt: resetAt },
        },
      );
    }
    // Secondary limits can come with no timing headers; GitHub documents waiting at least a minute.
    if (/secondary rate limit/i.test(bodyText)) {
      return new CogniPipeError(
        `GitHub API secondary rate limit hit (HTTP ${status}) and no Retry-After was sent. Wait at least one minute before retrying and reduce request frequency. This node does not retry automatically.`,
        {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          context: { status, minimumWaitSeconds: 60 },
        },
      );
    }
    if (exhausted) {
      return new CogniPipeError(
        `GitHub API rate limit exceeded (HTTP ${status}). The limit resets at ${resetAt}. Retry after that time, or use a token with a higher limit.`,
        {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          context: { status, rateLimitResetAt: resetAt },
        },
      );
    }
  }

  if (status === 422) {
    return new CogniPipeError(
      `GitHub rejected the request as invalid (HTTP 422): ${describeErrorBody(bodyText, token)}`,
      { code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED, context: { status } },
    );
  }

  return new CogniPipeError(
    `GitHub API returned HTTP ${status}: ${describeErrorBody(bodyText, token)}`,
    { code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED, context: { status } },
  );
}

/** Inputs for {@link githubRequest}. */
interface GitHubRequestOptions {
  /** Fully built request URL, query string included. */
  url: string;
  method: 'GET' | 'POST' | 'PATCH';
  /** The token VALUE. Only ever placed in the Authorization header. */
  token: string;
  /** The env var NAME the token came from, for error messages. */
  tokenEnv: string;
  /** `owner/name`, for error messages. */
  repo: string;
  /** Serialized JSON request body (POST and PATCH only). */
  body?: string;
  /** Exact 2xx status a success must have; any other status is an error. */
  expectedStatus?: number;
  /** Opt-in retry of rate-limited responses; see {@link isRetryableRateLimit}. */
  rateLimitPolicy?: z.output<typeof RateLimitPolicySchema> | undefined;
}

/**
 * True for the responses GitHub documents as "wait, then retry": HTTP 429, and a 403 that carries a
 * Retry-After header or names the secondary rate limit. A primary-limit 403 (quota used up, reset up
 * to an hour away) is not retried — no backoff policy of a few attempts would outlast it.
 */
function isRetryableRateLimit(response: Response, bodyText: string): boolean {
  if (response.status === 429) {
    return true;
  }
  return (
    response.status === 403 &&
    (response.headers.get('retry-after') !== null || /secondary rate limit/i.test(bodyText))
  );
}

/**
 * The one place that talks to GitHub: sends the required headers, enforces a 30 s
 * timeout per attempt (cleared in `finally`), turns every failure into a CogniPipeError and
 * returns the parsed JSON body as `unknown` — callers validate its shape.
 *
 * A failed POST that may already have taken effect (transport failure, unreadable or unexpected
 * response, HTTP 5xx) carries `context.outcomeUnknown: true`.
 */
async function githubRequest(options: GitHubRequestOptions): Promise<unknown> {
  const { url, method, token, tokenEnv, repo, body, expectedStatus, rateLimitPolicy } = options;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'User-Agent': USER_AGENT,
  };
  if (method === 'POST' || method === 'PATCH') {
    headers['Content-Type'] = 'application/json';
  }

  // POST creates something and is not idempotent; GET is read-only and PATCH closes an issue,
  // which has the same end state however often it runs.
  const mayHaveActed = method === 'POST';
  const unknownOutcome = mayHaveActed ? { [OUTCOME_UNKNOWN_CONTEXT_KEY]: true } : {};

  const attempt = async (): Promise<unknown> => {
    // A fresh controller and deadline per attempt, so a retry is not born already expired.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

    try {
      let currentUrl = url;
      // Definite assignment: the loop always assigns `response` before it can break.
      let response!: Response;
      for (let hop = 0; ; hop += 1) {
        try {
          response = await fetch(currentUrl, {
            method,
            headers,
            body,
            signal: controller.signal,
            redirect: 'manual',
          });
        } catch (err) {
          throw requestFailedError(err, token, mayHaveActed && !isPreSendFailure(err));
        }
        const location =
          response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
        if (location === null) {
          break;
        }
        const next = new URL(location, currentUrl);
        if (
          next.protocol !== 'https:' ||
          next.origin !== new URL(currentUrl).origin ||
          hop >= MAX_REDIRECTS
        ) {
          throw new CogniPipeError(
            `GitHub API redirected (HTTP ${response.status}) to a different origin, a non-https URL or too many times. Refusing to follow it so the request body and token stay with the configured host.`,
            {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: { status: response.status },
            },
          );
        }
        currentUrl = next.toString();
      }

      if (!response.ok) {
        // The status already says what went wrong, so an unreadable body (timeout
        // mid-read, dropped connection) must not mask it.
        const errBody = await response.text().catch(() => '');
        const httpError = buildHttpError(response, errBody, token, tokenEnv, repo);
        if (rateLimitPolicy !== undefined && isRetryableRateLimit(response, errBody)) {
          // GitHub asks for at least a minute when a secondary limit names no wait of its own.
          const retryAfter =
            response.headers.get('retry-after') ??
            (/secondary rate limit/i.test(errBody) ? '60' : null);
          throw new RateLimitError(httpError.message, retryAfter);
        }
        // A 5xx may have been produced after GitHub had already created the thing.
        throw mayHaveActed && response.status >= 500 ? withUnknownOutcome(httpError) : httpError;
      }

      if (expectedStatus !== undefined && response.status !== expectedStatus) {
        // The body is never read on this path; abort so a stalled body can't outlive the 30 s limit.
        controller.abort();
        throw new CogniPipeError(
          `GitHub API returned HTTP ${response.status} where HTTP ${expectedStatus} was expected. Check the target before retrying — the request may not have done what you intended.`,
          {
            code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
            context: { status: response.status, expectedStatus, ...unknownOutcome },
          },
        );
      }

      let bodyText: string;
      try {
        bodyText = await response.text();
      } catch (err) {
        // A body that never finishes arriving (dropped connection → "terminated", or the timeout firing
        // mid-read) is a transport failure, not a JSON problem.
        throw requestFailedError(err, token, mayHaveActed);
      }
      try {
        return JSON.parse(bodyText) as unknown;
      } catch (err) {
        // V8's SyntaxError quotes the body, which can hold PART of the token that exact-match
        // redaction cannot remove, so parser text is never echoed.
        const isSyntaxError = (Object(err) as { name?: unknown }).name === 'SyntaxError';
        throw new CogniPipeError(
          isSyntaxError
            ? 'GitHub API returned a response that could not be parsed as JSON.'
            : `GitHub API returned a response that could not be parsed as JSON: ${toErrorText(String(err), token)}`,
          {
            code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
            ...(mayHaveActed ? { context: unknownOutcome } : {}),
            cause: isSyntaxError
              ? Object.assign(new Error('Response body was not valid JSON.'), {
                  name: 'SyntaxError',
                })
              : sanitizeCause(err, [token]),
          },
        );
      }
    } finally {
      clearTimeout(timeoutId);
    }
  };

  return rateLimitPolicy === undefined ? attempt() : RetryManager.execute(attempt, rateLimitPolicy);
}

/**
 * Login of an issue/PR author. GitHub reports `user: null` for a deleted account,
 * which is a valid state and must not fail the whole list — it is shown as GitHub's
 * own placeholder, `ghost`. Returns `undefined` when `user` is absent or malformed.
 */
function readAuthor(user: unknown): string | undefined {
  if (user === null) {
    return 'ghost';
  }
  const login = asRecord(user)?.login;
  return typeof login === 'string' ? login : undefined;
}

/** Label names from an issue's `labels`, which GitHub sends as objects or (legacy) plain strings. */
function readLabels(labels: unknown): string[] | undefined {
  if (!Array.isArray(labels)) {
    return undefined;
  }
  const names: string[] = [];
  for (const label of labels as unknown[]) {
    const name = typeof label === 'string' ? label : asRecord(label)?.name;
    if (typeof name !== 'string') {
      return undefined;
    }
    names.push(name);
  }
  return names;
}

/** A body is a string, `null`, or absent (treated as `null`); anything else is malformed. */
function readBody(body: unknown): string | null | undefined {
  if (body === undefined || body === null) {
    return null;
  }
  return typeof body === 'string' ? body : undefined;
}

/** GitHub identifiers (issue/PR numbers, comment ids) are positive safe integers. */
function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Validates the fields this node relies on and maps one raw GitHub issue to {@link GitHubIssueSummary}. */
function mapIssue(raw: unknown): GitHubIssueSummary {
  const issue = asRecord(raw);
  const author = issue === null ? undefined : readAuthor(issue.user);
  const labels = issue === null ? undefined : readLabels(issue.labels);
  const body = issue === null ? undefined : readBody(issue.body);
  if (
    issue === null ||
    author === undefined ||
    labels === undefined ||
    body === undefined ||
    !isPositiveSafeInteger(issue.number) ||
    typeof issue.title !== 'string' ||
    typeof issue.state !== 'string' ||
    typeof issue.html_url !== 'string' ||
    typeof issue.created_at !== 'string' ||
    typeof issue.updated_at !== 'string'
  ) {
    throw incompleteResponseError('an issue');
  }
  return {
    number: issue.number,
    title: issue.title,
    state: issue.state,
    url: issue.html_url,
    author,
    labels,
    createdAt: issue.created_at,
    updatedAt: issue.updated_at,
    body,
  };
}

/** Validates the fields this node relies on and maps a raw GitHub pull request to {@link GitHubPullRequestSummary}. */
function mapPullRequest(raw: unknown): GitHubPullRequestSummary {
  const pr = asRecord(raw);
  const author = pr === null ? undefined : readAuthor(pr.user);
  const body = pr === null ? undefined : readBody(pr.body);
  const baseRef = pr === null ? undefined : asRecord(pr.base)?.ref;
  const headRef = pr === null ? undefined : asRecord(pr.head)?.ref;
  if (
    pr === null ||
    author === undefined ||
    body === undefined ||
    typeof baseRef !== 'string' ||
    typeof headRef !== 'string' ||
    !isPositiveSafeInteger(pr.number) ||
    typeof pr.title !== 'string' ||
    typeof pr.state !== 'string' ||
    typeof pr.draft !== 'boolean' ||
    typeof pr.merged !== 'boolean' ||
    typeof pr.html_url !== 'string' ||
    typeof pr.additions !== 'number' ||
    typeof pr.deletions !== 'number' ||
    typeof pr.changed_files !== 'number' ||
    typeof pr.created_at !== 'string' ||
    typeof pr.updated_at !== 'string'
  ) {
    throw incompleteResponseError('a pull request');
  }
  return {
    number: pr.number,
    title: pr.title,
    state: pr.state,
    draft: pr.draft,
    merged: pr.merged,
    author,
    url: pr.html_url,
    body,
    baseRef,
    headRef,
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changed_files,
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
  };
}

/** Validates the fields this node relies on and maps a raw GitHub comment to the `create-comment` output. */
function mapComment(raw: unknown): Pick<GitHubCreateCommentOutput, 'id' | 'url' | 'createdAt'> {
  const comment = asRecord(raw);
  if (
    comment === null ||
    !isPositiveSafeInteger(comment.id) ||
    typeof comment.html_url !== 'string' ||
    typeof comment.created_at !== 'string'
  ) {
    throw incompleteResponseError('a comment', true);
  }
  return { id: comment.id, url: comment.html_url, createdAt: comment.created_at };
}

/** Validates `number`, `html_url` and `state` — the fields shared by both issue write actions. */
function mapIssueRef(
  raw: unknown,
  what: string,
  mayHaveActed = false,
): { number: number; url: string; state: string } {
  const issue = asRecord(raw);
  if (
    issue === null ||
    !isPositiveSafeInteger(issue.number) ||
    typeof issue.html_url !== 'string' ||
    issue.html_url === '' ||
    typeof issue.state !== 'string' ||
    issue.state === ''
  ) {
    throw incompleteResponseError(what, mayHaveActed);
  }
  return { number: issue.number, url: issue.html_url, state: issue.state };
}

/** Validates a `create-issue` response, which additionally must carry a string `title`. */
function mapCreatedIssue(
  raw: unknown,
): Pick<GitHubCreateIssueOutput, 'number' | 'url' | 'title' | 'state'> {
  const ref = mapIssueRef(raw, 'the created issue', true);
  const title = asRecord(raw)?.title;
  if (typeof title !== 'string') {
    throw incompleteResponseError('the created issue', true);
  }
  return { ...ref, title };
}

/**
 * Config schema failures carry the full rejected value in `context.received`. Redact it for
 * `baseUrl` (the only secret-bearing field) so a malformed URL with embedded credentials is
 * never echoed. Other fields (repo, numbers, body) are not secrets and pass through unchanged.
 */
function parseConfig(config: NodeConfig) {
  try {
    return GitHubConfigParser.parse(config);
  } catch (err) {
    if (isCogniPipeError(err) && err.context?.['path'] === 'baseUrl') {
      throw new CogniPipeError(err.message, {
        code: err.code,
        context: { path: 'baseUrl' },
      });
    }
    throw err;
  }
}

/**
 * GitHub REST API node.
 * Supports `list-issues`, `get-pr`, `create-comment`, `create-issue` and `close-issue`. Reads the token from
 * process.env[config.tokenEnv] — never accepts the token directly in config.
 *
 * @example
 * The steps below are a fragment of a workflow; add a top-level name and a semver version to run it.
 * ```yaml
 * steps:
 *   - name: fetch-issues
 *     uses: '@cognipipe/node-github'
 *     config:
 *       action: list-issues
 *       repo: your-org/your-repo
 *       state: open
 *   - name: summarize
 *     uses: '@cognipipe/node-openai'
 *     dependsOn: ['fetch-issues']
 *     config:
 *       model: gpt-4o
 *       prompt: 'Summarize these issues: {{ steps.fetch-issues.output.text }}'
 * ```
 */
@CogniNode({ type: '@cognipipe/node-github', version: '1.0.0' })
export class GitHubNode extends BaseNode {
  async execute(config: NodeConfig, _ctx: IExecutionContext): Promise<GitHubNodeOutput> {
    const cfg = parseConfig(config);

    // baseUrl is validated before the token read so a bad URL is reported even
    // when no token is set, and neither error ever echoes the raw URL value.
    const baseUrl = cfg.baseUrl ?? DEFAULT_BASE_URL;
    const parsedBaseUrl = new URL(baseUrl);
    if (parsedBaseUrl.username !== '' || parsedBaseUrl.password !== '') {
      throw new CogniPipeError(
        'GitHubNode baseUrl must not contain a username or password. Remove the credentials from baseUrl.',
        { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID, context: { field: 'baseUrl' } },
      );
    }
    if (parsedBaseUrl.protocol !== 'https:') {
      throw new CogniPipeError(
        `GitHubNode requires an https:// baseUrl to avoid sending the token over cleartext. Got scheme "${parsedBaseUrl.protocol}" for ${parsedBaseUrl.host}.`,
        {
          code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID,
          context: { field: 'baseUrl', protocol: parsedBaseUrl.protocol },
        },
      );
    }

    assertCredentialHostAllowed(baseUrl, { nodeLabel: 'GitHubNode', field: 'baseUrl' });
    // Operator policy (COGNIPIPE_ALLOWED_ENV_VARS), checked before the variable is even read.
    assertCredentialEnvAllowed(cfg.tokenEnv, { nodeLabel: 'GitHubNode', field: 'tokenEnv' });

    // Own-property check: process.env['toString'] would otherwise return the
    // inherited Object.prototype method and crash .trim() with a TypeError.
    const rawToken = Object.hasOwn(process.env, cfg.tokenEnv)
      ? process.env[cfg.tokenEnv]
      : undefined;
    const token = typeof rawToken === 'string' ? rawToken.trim() : undefined;
    if (!token) {
      throw new CogniPipeError(
        `Environment variable "${cfg.tokenEnv}" is not set. GitHubNode requires a GitHub token with access to "${cfg.repo}".`,
        { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID, context: { tokenEnv: cfg.tokenEnv } },
      );
    }
    // Printable ASCII only: an internal line break makes fetch throw a TypeError that contains the header value.
    if (/[^\x21-\x7e]/.test(token)) {
      throw new CogniPipeError(
        `Environment variable "${cfg.tokenEnv}" contains whitespace, control or non-ASCII characters, so it cannot be a GitHub token. Check it for a stray quote, line break or copy-paste artifact.`,
        { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID, context: { tokenEnv: cfg.tokenEnv } },
      );
    }

    switch (cfg.action) {
      case 'list-issues':
        return this.listIssues(cfg, baseUrl, token);
      case 'get-pr':
        return this.getPullRequest(cfg, baseUrl, token);
      case 'create-comment':
        return this.createComment(cfg, baseUrl, token);
      case 'create-issue':
        return this.#createIssue(cfg, baseUrl, token);
      case 'close-issue':
        return this.#closeIssue(cfg, baseUrl, token);
    }
  }

  /** `GET /repos/{owner}/{repo}/issues`, minus the pull requests GitHub mixes into that list. */
  private async listIssues(
    cfg: ListIssuesConfig,
    baseUrl: string,
    token: string,
  ): Promise<GitHubListIssuesOutput> {
    const url = buildApiUrl(baseUrl, `/repos/${cfg.repo}/issues`);
    const query = new URLSearchParams({ state: cfg.state });
    if (cfg.labels !== undefined && cfg.labels.length > 0) {
      query.set('labels', cfg.labels.join(','));
    }
    query.set('per_page', String(cfg.perPage));
    query.set('page', String(cfg.page));
    url.search = query.toString();

    const data = await githubRequest({
      url: url.toString(),
      method: 'GET',
      token,
      tokenEnv: cfg.tokenEnv,
      repo: cfg.repo,
      rateLimitPolicy: cfg.rateLimitPolicy,
    });
    if (!Array.isArray(data)) {
      throw incompleteResponseError('the issues list');
    }

    const issues: GitHubIssueSummary[] = [];
    for (const item of data as unknown[]) {
      // GitHub treats every pull request as an issue, so this endpoint returns both;
      // only pull requests carry a `pull_request` key.
      if (asRecord(item)?.pull_request !== undefined) {
        continue;
      }
      issues.push(mapIssue(item));
    }

    return {
      action: 'list-issues',
      issues,
      count: issues.length,
      text: issues.map(issue => `#${issue.number} [${issue.state}] ${issue.title}`).join('\n'),
    };
  }

  /** `GET /repos/{owner}/{repo}/pulls/{number}`. */
  private async getPullRequest(
    cfg: GetPrConfig,
    baseUrl: string,
    token: string,
  ): Promise<GitHubGetPrOutput> {
    const data = await githubRequest({
      url: buildApiUrl(baseUrl, `/repos/${cfg.repo}/pulls/${cfg.number}`).toString(),
      method: 'GET',
      token,
      tokenEnv: cfg.tokenEnv,
      repo: cfg.repo,
      rateLimitPolicy: cfg.rateLimitPolicy,
    });
    return { action: 'get-pr', pullRequest: mapPullRequest(data) };
  }

  /**
   * `POST /repos/{owner}/{repo}/issues/{number}/comments`. GitHub models a pull
   * request's conversation as issue comments, so this one endpoint serves both.
   *
   * Not idempotent: if GitHub accepts the POST but the response is lost or unreadable
   * (timeout, dropped connection, unreadable body), this step fails even though the
   * comment may exist, and a workflow `retry` would post a second one.
   */
  private async createComment(
    cfg: CreateCommentConfig,
    baseUrl: string,
    token: string,
  ): Promise<GitHubCreateCommentOutput> {
    const data = await githubRequest({
      url: buildApiUrl(baseUrl, `/repos/${cfg.repo}/issues/${cfg.issueNumber}/comments`).toString(),
      method: 'POST',
      token,
      tokenEnv: cfg.tokenEnv,
      repo: cfg.repo,
      rateLimitPolicy: cfg.rateLimitPolicy,
      body: JSON.stringify({ body: cfg.body }),
      expectedStatus: 201,
    });
    return { action: 'create-comment', ...mapComment(data) };
  }

  /**
   * `POST /repos/{owner}/{repo}/issues`. Only the optional keys that are configured
   * are sent; nothing is serialized as `undefined`.
   *
   * Not idempotent: if GitHub creates the issue but the response is lost or unreadable
   * (timeout, dropped connection, unreadable body), this step fails even though the
   * issue exists, and a workflow `retry` would create a duplicate. Do not set `retry`
   * on a `create-issue` step.
   *
   * GitHub silently drops `labels` and `assignees` the token is not permitted to set
   * (for example when it lacks push access) and still answers 201, so the created
   * issue may carry fewer of them than were requested.
   */
  async #createIssue(
    cfg: CreateIssueConfig,
    baseUrl: string,
    token: string,
  ): Promise<GitHubCreateIssueOutput> {
    const payload: { title: string; body?: string; labels?: string[]; assignees?: string[] } = {
      title: cfg.title,
    };
    if (cfg.body !== undefined) {
      payload.body = cfg.body;
    }
    if (cfg.labels !== undefined) {
      payload.labels = cfg.labels;
    }
    if (cfg.assignees !== undefined) {
      payload.assignees = cfg.assignees;
    }

    const data = await githubRequest({
      url: buildApiUrl(baseUrl, `/repos/${cfg.repo}/issues`).toString(),
      method: 'POST',
      token,
      tokenEnv: cfg.tokenEnv,
      repo: cfg.repo,
      rateLimitPolicy: cfg.rateLimitPolicy,
      body: JSON.stringify(payload),
      expectedStatus: 201,
    });
    return { action: 'create-issue', ...mapCreatedIssue(data) };
  }

  /**
   * `PATCH /repos/{owner}/{repo}/issues/{issueNumber}` with `state: 'closed'` and a
   * `state_reason` (`completed` by default, or `not_planned`).
   *
   * GitHub's issues endpoint also accepts pull request numbers, so this action closes
   * a pull request (without merging it) when `issueNumber` belongs to one. The response
   * is returned as normal; a `pull_request` key in it is not an error.
   */
  async #closeIssue(
    cfg: CloseIssueConfig,
    baseUrl: string,
    token: string,
  ): Promise<GitHubCloseIssueOutput> {
    const data = await githubRequest({
      url: buildApiUrl(baseUrl, `/repos/${cfg.repo}/issues/${cfg.issueNumber}`).toString(),
      method: 'PATCH',
      token,
      tokenEnv: cfg.tokenEnv,
      repo: cfg.repo,
      rateLimitPolicy: cfg.rateLimitPolicy,
      body: JSON.stringify({ state: 'closed', state_reason: cfg.reason }),
      expectedStatus: 200,
    });
    return { action: 'close-issue', ...mapIssueRef(data, 'the closed issue') };
  }
}
