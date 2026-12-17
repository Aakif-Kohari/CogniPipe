/**
 * @module SlackMessageNode
 *
 * Slack node for CogniPipe workflows. Posts plain-text and Block Kit messages
 * to a channel — or as a reply inside an existing thread — through Slack's
 * `chat.postMessage` Web API method.
 * Uses Node.js 22's built-in fetch — no `@slack/web-api` dependency.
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
  readHeaderSafeCredential,
} from '@cognipipe/sdk';
import type { IExecutionContext, NodeConfig, NodeOutput } from '@cognipipe/types';
import {
  CogniPipeError,
  COGNIPIPE_ERROR_CODES,
  MAX_ERROR_TEXT_CHARS,
  OUTCOME_UNKNOWN_CONTEXT_KEY,
  isPreSendFailure,
  excerpt,
  sanitizeCause,
} from '@cognipipe/core';
import { URL } from 'node:url';
import { z } from 'zod';

/**
 * Output of a successful `postMessage` call.
 */
export interface SlackMessageNodeOutput extends NodeOutput {
  /** Always `true` — a Slack `ok: false` response throws instead of returning. */
  ok: true;
  /** The channel ID Slack resolved, e.g. `"C0123ABCD"` (even when the config used `"#general"`). */
  channel: string;
  /** Message timestamp, e.g. `"1712345678.000100"`. Use as `threadTs` to reply in a thread. */
  ts: string;
}

/**
 * Output of a successful `postToThread` call.
 */
export interface SlackThreadReplyOutput extends NodeOutput {
  /** Always `true` — a Slack `ok: false` response throws instead of returning. */
  ok: true;
  /** The channel ID Slack resolved, e.g. `"C0123ABCD"` (even when the config used `"#general"`). */
  channel: string;
  /** The reply's own timestamp, e.g. `"1712345678.000200"`. */
  ts: string;
  /** Echoes the parent message's `ts` — the `threadTs` the reply was posted under. */
  threadTs: string;
}

/**
 * One Block Kit block. Only the mandatory `type` is validated — Slack owns the
 * (large and frequently changing) Block Kit grammar, so every other key is
 * passed through untouched and Slack reports anything it dislikes.
 */
const BlockSchema = z.looseObject({ type: z.string().min(1) });

/**
 * Config for the `postMessage` action.
 * `tokenEnv` is the NAME of an environment variable — the token itself is never
 * accepted in config.
 */
const PostMessageSchema = z
  .object({
    action: z.literal('postMessage'),
    tokenEnv: z.string().min(1).default('SLACK_BOT_TOKEN'),
    /** `"#general"` or a channel ID such as `"C0123ABCD"`. */
    channel: z.string().min(1),
    text: z.string().min(1).optional(),
    /** Slack allows at most 50 blocks per message. */
    blocks: z.array(BlockSchema).min(1).max(50).optional(),
    unfurlLinks: z.boolean().optional(),
    /** Slack Web API base URL. Must be https. Defaults to `https://slack.com/api`. */
    baseUrl: z.string().url().optional(),
    /** Opt-in: retry HTTP 429 responses with backoff. Omit to fail on the first 429. */
    rateLimitPolicy: RateLimitPolicySchema.optional(),
  })
  .refine(config => config.text !== undefined || config.blocks !== undefined, {
    message: 'Provide at least one of "text" or "blocks"',
    path: ['text'],
  });

/** Validated `postMessage` config, with defaults applied. */
type PostMessageConfig = z.output<typeof PostMessageSchema>;

/**
 * Config for the `postToThread` action: the same shared fields as `postMessage`
 * plus the parent message's timestamp. Declared as its own schema so the
 * `postMessage` variant above stays untouched.
 */
const PostToThreadSchema = z
  .object({
    action: z.literal('postToThread'),
    tokenEnv: z.string().min(1).default('SLACK_BOT_TOKEN'),
    /** `"#general"` or a channel ID such as `"C0123ABCD"`. Must be the parent message's channel. */
    channel: z.string().min(1),
    text: z.string().min(1).optional(),
    /** Slack allows at most 50 blocks per message. */
    blocks: z.array(BlockSchema).min(1).max(50).optional(),
    unfurlLinks: z.boolean().optional(),
    /** Slack Web API base URL. Must be https. Defaults to `https://slack.com/api`. */
    baseUrl: z.string().url().optional(),
    /** Opt-in: retry HTTP 429 responses with backoff. Omit to fail on the first 429. */
    rateLimitPolicy: RateLimitPolicySchema.optional(),
    /**
     * The parent message's `ts`, e.g. `"1712345678.000100"`. Matched strictly (no
     * trimming) so a stray space from a template fails here instead of in Slack.
     */
    threadTs: z
      .string()
      .regex(
        /^\d+\.\d+$/,
        'threadTs must be the parent message\'s ts: digits, a dot, digits (for example "1712345678.000100") with no surrounding whitespace',
      ),
    /** Sent as `reply_broadcast`: also show the reply in the channel. */
    replyBroadcast: z.boolean().optional(),
  })
  .refine(config => config.text !== undefined || config.blocks !== undefined, {
    message: 'Provide at least one of "text" or "blocks"',
    path: ['text'],
  });

/** Validated `postToThread` config, with defaults applied. */
type PostToThreadConfig = z.output<typeof PostToThreadSchema>;

/**
 * Config accepted by {@link SlackMessageNode}. `action` may be omitted, in which
 * case it means `postMessage`.
 */
export type SlackMessageConfig =
  | (Omit<z.input<typeof PostMessageSchema>, 'action'> & { action?: 'postMessage' })
  | z.input<typeof PostToThreadSchema>;

/**
 * Treats a missing `action` as `postMessage` before the union is evaluated.
 * An unknown `action` is left untouched so the union rejects it.
 */
function withDefaultAction(raw: unknown): unknown {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if (record.action === undefined) {
      return { ...record, action: 'postMessage' };
    }
  }
  return raw;
}

/**
 * Config schema: an `action`-keyed discriminated union. A new action is one more
 * schema in this array plus one more `case` in `execute()` — existing variants
 * are never edited.
 */
const SlackConfig = defineConfig(
  z.preprocess(
    withDefaultAction,
    z.discriminatedUnion('action', [PostMessageSchema, PostToThreadSchema]),
  ),
);

const DEFAULT_BASE_URL = 'https://slack.com/api';
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Prepares a response body for an error message or context: the bot token is
 * replaced first (so truncation can never leave a partial token behind), then
 * the result is truncated.
 */
function safeBodySnippet(body: string, token: string): string {
  return excerpt(body.split(token).join('[REDACTED]'), MAX_ERROR_TEXT_CHARS);
}

/**
 * Marks a failure that happened after the request was sent, when Slack may still have posted the
 * message. Every Slack action is a non-idempotent POST, so a blind retry could post it twice.
 */
const UNKNOWN_OUTCOME = { [OUTCOME_UNKNOWN_CONTEXT_KEY]: true } as const;

/** Joins baseUrl + endpoint without double slashes and without mangling query strings. */
function buildEndpointUrl(baseUrl: string, endpoint: string): string {
  const url = new URL(baseUrl);
  let pathname = url.pathname;
  while (pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }
  url.pathname = `${pathname}/${endpoint}`;
  return url.toString();
}

/**
 * Returns an actionable next step for the Slack errors users hit most often,
 * or `undefined` for anything else. `tokenEnv` is the variable NAME, never the token.
 */
function getSlackErrorHint(error: string, tokenEnv: string, needed?: string): string | undefined {
  switch (error) {
    case 'invalid_auth':
    case 'not_authed':
    case 'token_revoked':
    case 'account_inactive':
      return `Hint: Slack rejected the token in the "${tokenEnv}" environment variable. Check that it is a valid, non-revoked bot token for this workspace.`;
    case 'channel_not_found':
      return 'Hint: Check the "channel" value (use a channel ID such as C0123ABCD, or #name for a public channel). Private channels are only visible to the bot after it is invited.';
    case 'not_in_channel':
      return 'Hint: Invite the bot to the channel first (in Slack: /invite @YourBotName).';
    case 'is_archived':
      return 'Hint: The channel is archived. Unarchive it or choose another channel.';
    case 'invalid_blocks':
      return 'Hint: Slack rejected the "blocks" payload. Validate it in the Slack Block Kit Builder.';
    case 'missing_scope':
      return needed
        ? `Hint: The bot token is missing the "${needed}" scope. Add it under OAuth & Permissions in your Slack app settings, then reinstall the app.`
        : 'Hint: The bot token is missing a required scope (chat:write is required). Add it under OAuth & Permissions in your Slack app settings, then reinstall the app.';
    default:
      return undefined;
  }
}

/** Maps a failure of `fetch()` or of reading the response body to a CogniPipeError. */
function toRequestError(err: unknown, signal: AbortSignal, token: string): CogniPipeError {
  // A sanitised copy: the original error can carry the token, and loggers print the whole chain.
  const cause = sanitizeCause(err, [token]);

  if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
    return new CogniPipeError(`Slack API request timed out after ${DEFAULT_TIMEOUT_MS}ms.`, {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      context: { timeoutMs: DEFAULT_TIMEOUT_MS, ...UNKNOWN_OUTCOME },
      cause,
    });
  }

  return new CogniPipeError(
    `Slack API request failed: ${safeBodySnippet(err instanceof Error ? err.message : String(err), token)}`,
    {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      context: isPreSendFailure(err) ? {} : { ...UNKNOWN_OUTCOME },
      cause,
    },
  );
}

/** The user-facing text of an HTTP 429, and the (token-safe) Retry-After value it names. */
function describeRateLimit(
  response: Response,
  token: string,
): { message: string; retryAfter: string | null } {
  const rawRetryAfter = response.headers.get('Retry-After');
  const retryAfter = rawRetryAfter !== null ? safeBodySnippet(rawRetryAfter, token) : null;
  return {
    retryAfter,
    message:
      retryAfter !== null
        ? `Slack API rate limit exceeded (HTTP 429). Slack asks you to retry after ${retryAfter} seconds. Set "retry:" on this step (or "rateLimitPolicy" in the node config) to retry automatically.`
        : 'Slack API rate limit exceeded (HTTP 429). Retry later, or set "retry:" on this step (or "rateLimitPolicy" in the node config) to retry automatically.',
  };
}

/** The fields every action sends to `chat.postMessage`, whatever else it adds. */
type SharedSlackConfig = Omit<PostMessageConfig, 'action'>;

/** Request fields only some actions add to the shared body. */
interface ExtraRequestFields {
  thread_ts?: string;
  reply_broadcast?: boolean;
}

/** The part of a successful Slack response every action returns. */
interface SlackPostResult {
  channel: string;
  ts: string;
}

/**
 * Calls `chat.postMessage` and validates Slack's response. Every action goes
 * through here so error handling (ok: false hints, 429, timeout, 500-character
 * body cap, token redaction, outcomeUnknown) can never drift between them.
 */
async function sendChatPostMessage(
  cfg: SharedSlackConfig,
  extra: ExtraRequestFields,
): Promise<SlackPostResult> {
  const baseUrl = cfg.baseUrl ?? DEFAULT_BASE_URL;
  const { protocol, username, password } = new URL(baseUrl);
  if (username !== '' || password !== '') {
    // The value is deliberately not echoed: it holds a credential.
    throw new CogniPipeError(
      'SlackMessageNode baseUrl must not contain a username or password. Remove the "user:password@" part.',
      { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID },
    );
  }
  if (protocol !== 'https:') {
    throw new CogniPipeError(
      `SlackMessageNode requires an https:// baseUrl to avoid sending the bot token over cleartext. Got protocol "${protocol}".`,
      { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID, context: { protocol } },
    );
  }

  assertCredentialHostAllowed(baseUrl, { nodeLabel: 'SlackMessageNode', field: 'baseUrl' });

  // Operator policy (COGNIPIPE_ALLOWED_ENV_VARS), checked before the variable is even read.
  assertCredentialEnvAllowed(cfg.tokenEnv, { nodeLabel: 'SlackMessageNode', field: 'tokenEnv' });

  const token = readHeaderSafeCredential(
    process.env[cfg.tokenEnv],
    cfg.tokenEnv,
    'SlackMessageNode',
  );
  if (!token) {
    throw new CogniPipeError(
      `Environment variable "${cfg.tokenEnv}" is not set. SlackMessageNode requires a Slack bot token.`,
      { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID, context: { tokenEnv: cfg.tokenEnv } },
    );
  }

  /** One HTTP exchange. A retry (opt-in rateLimitPolicy) gets a fresh controller and deadline. */
  const exchange = async (): Promise<{ response: Response; responseText: string }> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

    let response: Response;
    let responseText: string;

    try {
      try {
        response = await fetch(buildEndpointUrl(baseUrl, 'chat.postMessage'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json; charset=utf-8',
          },
          // JSON.stringify drops keys whose value is undefined.
          body: JSON.stringify({
            channel: cfg.channel,
            text: cfg.text,
            blocks: cfg.blocks,
            unfurl_links: cfg.unfurlLinks,
            ...extra,
          }),
          // The Slack API has no reason to redirect. 'manual' lets this node reject the 3xx
          // explicitly: with 'error', fetch throws a generic TypeError before the status is
          // visible, which would be misreported as an unknown-outcome write.
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (err) {
        throw toRequestError(err, controller.signal, token);
      }
      if (response.status >= 300 && response.status < 400) {
        try {
          void response.body?.cancel().catch(() => undefined);
        } catch {
          // An already-consumed or mocked stream can throw here; there is nothing to recover.
        }
        throw new CogniPipeError(
          `Slack API responded with a redirect (HTTP ${response.status}); redirects are not followed.`,
          {
            code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
            context: { status: response.status },
          },
        );
      }
      try {
        // Read the body while the timeout is still armed so a stalled body can't hang the step.
        responseText = await response.text();
      } catch (err) {
        // On an error status the status already says what happened (a 429 must stay retryable, a
        // 401 is a definite rejection), even if the body then stalled until the timeout.
        if (response.ok) {
          throw toRequestError(err, controller.signal, token);
        }
        responseText = '[response body could not be read]';
      }
    } finally {
      clearTimeout(timeoutId);
    }

    if (response.status === 429 && cfg.rateLimitPolicy !== undefined) {
      throw new RateLimitError(
        describeRateLimit(response, token).message,
        response.headers.get('Retry-After'),
      );
    }

    return { response, responseText };
  };

  const { response, responseText } =
    cfg.rateLimitPolicy === undefined
      ? await exchange()
      : await RetryManager.execute(exchange, cfg.rateLimitPolicy);

  if (response.status === 429) {
    const { message, retryAfter } = describeRateLimit(response, token);
    throw new CogniPipeError(message, {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      context: { status: 429, retryAfter },
    });
  }

  if (!response.ok) {
    throw new CogniPipeError(
      `Slack API returned ${response.status}: ${safeBodySnippet(responseText, token)}`,
      {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        // A 5xx may have been produced after Slack already stored the message.
        context: { status: response.status, ...(response.status >= 500 ? UNKNOWN_OUTCOME : {}) },
      },
    );
  }

  let data: unknown;
  try {
    data = JSON.parse(responseText);
  } catch {
    throw new CogniPipeError(
      `Slack API returned a response that could not be parsed as JSON: ${safeBodySnippet(responseText, token)}`,
      {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: { status: response.status, ...UNKNOWN_OUTCOME },
        // Parser text quotes the body and can hold part of the token, so it is never attached.
        cause: Object.assign(new Error('Response body was not valid JSON.'), {
          name: 'SyntaxError',
        }),
      },
    );
  }

  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new CogniPipeError(
      'Slack API returned an unexpected response (expected a JSON object).',
      {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: { ...UNKNOWN_OUTCOME },
      },
    );
  }

  const result = data as Record<string, unknown>;

  // A body without a boolean `ok` establishes neither success nor rejection, and the request was
  // sent: the message may have been posted.
  if (typeof result.ok !== 'boolean') {
    throw new CogniPipeError('Slack API returned a response without a boolean "ok" field.', {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      context: { ...UNKNOWN_OUTCOME },
    });
  }

  // Slack reports most failures as HTTP 200 with { ok: false, error: "..." },
  // so checking response.ok alone is not enough.
  if (result.ok !== true) {
    const slackError = safeBodySnippet(
      typeof result.error === 'string' ? result.error : 'unknown_error',
      token,
    );
    const needed =
      typeof result.needed === 'string' ? safeBodySnippet(result.needed, token) : undefined;
    const hint = getSlackErrorHint(slackError, cfg.tokenEnv, needed);

    throw new CogniPipeError(
      hint ? `Slack API error "${slackError}". ${hint}` : `Slack API error "${slackError}".`,
      {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: { slackError, needed },
      },
    );
  }

  const { channel, ts } = result;
  if (typeof channel !== 'string' || typeof ts !== 'string') {
    throw new CogniPipeError(
      'Slack API returned an incomplete response: expected string "channel" and "ts" fields.',
      {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        // Slack said ok: true, so the message was posted; only its id could not be read.
        context: { ...UNKNOWN_OUTCOME },
      },
    );
  }

  return { channel, ts };
}

/** Posts a new top-level message. */
async function postMessage(cfg: PostMessageConfig): Promise<SlackMessageNodeOutput> {
  const { channel, ts } = await sendChatPostMessage(cfg, {});
  return { ok: true, channel, ts };
}

/** Posts a reply under the message whose `ts` is `cfg.threadTs`. */
async function postToThread(cfg: PostToThreadConfig): Promise<SlackThreadReplyOutput> {
  const { channel, ts } = await sendChatPostMessage(cfg, {
    thread_ts: cfg.threadTs,
    reply_broadcast: cfg.replyBroadcast,
  });
  return { ok: true, channel, ts, threadTs: cfg.threadTs };
}

/**
 * Slack `chat.postMessage` node.
 * Posts a plain-text message, a Block Kit message, or both (then `text` is the
 * notification fallback). With `action: postToThread` the message is posted as a
 * reply under an earlier message instead. Reads the bot token from
 * `process.env[config.tokenEnv]` — never accepts the token directly in config.
 *
 * @example
 * ```yaml
 * steps:
 *   - name: notify
 *     uses: '@cognipipe/node-slack'
 *     config:
 *       channel: '#engineering'
 *       text: 'Deployment complete!'
 * ```
 *
 * @example
 * ```yaml
 * steps:
 *   - name: follow-up
 *     uses: '@cognipipe/node-slack'
 *     dependsOn: ['notify']
 *     config:
 *       action: postToThread
 *       channel: '{{ steps.notify.output.channel }}'
 *       threadTs: '{{ steps.notify.output.ts }}'
 *       text: 'Rollout finished ✅'
 * ```
 */
@CogniNode({ type: '@cognipipe/node-slack', version: '1.0.0' })
export class SlackMessageNode extends BaseNode {
  async execute(
    config: NodeConfig,
    _ctx: IExecutionContext,
  ): Promise<SlackMessageNodeOutput | SlackThreadReplyOutput> {
    const cfg = SlackConfig.parse(config);

    switch (cfg.action) {
      case 'postMessage':
        return postMessage(cfg);
      case 'postToThread':
        return postToThread(cfg);
    }
  }
}
