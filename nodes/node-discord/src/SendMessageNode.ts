/**
 * @module SendMessageNode
 *
 * Discord node for CogniPipe workflows. Posts plain-text and rich embed
 * messages to a Discord channel through a webhook — no bot token and no
 * gateway connection. Uses Node.js 22+'s built-in fetch; no Discord SDK
 * dependency.
 *
 * The webhook URL is itself a credential (anyone holding it can post to the
 * channel), so it is never accepted in workflow config. Config carries only
 * the NAME of the environment variable to read it from (`webhookUrlEnv`,
 * default `DISCORD_WEBHOOK_URL`).
 */

import {
  BaseNode,
  CogniNode,
  assertCredentialEnvAllowed,
  assertCredentialHostAllowed,
  defineConfig,
} from '@cognipipe/sdk';
import type { IExecutionContext, NodeConfig, NodeOutput } from '@cognipipe/types';
import {
  CogniPipeError,
  COGNIPIPE_ERROR_CODES,
  OUTCOME_UNKNOWN_CONTEXT_KEY,
  isPreSendFailure,
  excerpt,
  isCogniPipeError,
  redactSecrets,
} from '@cognipipe/core';
import { URL } from 'node:url';
import { z } from 'zod';

/**
 * Output of a successful message send. Discord returns the created message
 * because the request asks for `?wait=true`; a response missing either field
 * is an error rather than a partial result.
 */
export interface SendMessageNodeOutput extends NodeOutput {
  /** Always `true` — a failed send throws instead of returning. */
  ok: true;
  /** ID of the message Discord created, as a string. */
  messageId: string;
  /** ID of the channel the message was posted to, as a string. */
  channelId: string;
}

/**
 * Embed text field whose length is measured the way Discord measures it:
 * leading and trailing whitespace is excluded ("trimmed automatically" per
 * the Embed Limits documentation), so a padded value within the limit
 * passes and whitespace-only text counts as empty. The value itself is
 * sent untouched — Discord applies the same trimming server-side.
 */
function boundedEmbedText(maxLength: number): z.ZodString {
  return z.string().refine(value => {
    const trimmedLength = value.trim().length;
    return trimmedLength >= 1 && trimmedLength <= maxLength;
  }, `Must be between 1 and ${maxLength} characters long, excluding leading and trailing whitespace`);
}

/**
 * Embed URL field restricted to the schemes Discord accepts for embed
 * links/media: `http:` and `https:`. Plain `.url()` also accepts e.g.
 * `mailto:`/`javascript:`, which Discord rejects at send time — and
 * `attachment://` references are never accepted because this node does not
 * upload files/attachments.
 */
function httpEmbedUrl(): z.ZodString {
  return z
    .string()
    .url()
    .refine(value => {
      try {
        const protocol = new URL(value).protocol;
        return protocol === 'http:' || protocol === 'https:';
      } catch {
        return false;
      }
    }, 'Must be an http:// or https:// URL');
}

/**
 * One message embed. Field limits mirror Discord's own limits so a config
 * error surfaces here (as `NODE_CONFIG_INVALID`) instead of as an opaque
 * Discord 400 at request time.
 */
const EmbedSchema = z.object({
  /** Embed title. Discord allows at most 256 characters, excluding leading/trailing whitespace. */
  title: boundedEmbedText(256).optional(),
  /** Embed body text. Discord allows at most 4096 characters, excluding leading/trailing whitespace. */
  description: boundedEmbedText(4096).optional(),
  /** Title link URL. Must be http(s). */
  url: httpEmbedUrl().optional(),
  /** Left border colour as a decimal RGB integer (0–16,777,215), e.g. `0x5865f2` written in decimal. */
  color: z.number().int().min(0).max(16_777_215).optional(),
  /** ISO 8601 timestamp shown at the bottom of the embed. */
  timestamp: z.string().datetime().optional(),
  /** Author block shown at the top of the embed. */
  author: z
    .object({
      /** Author name (1–256 characters, excluding leading/trailing whitespace). */
      name: boundedEmbedText(256),
      /** Optional author profile URL. Must be http(s). */
      url: httpEmbedUrl().optional(),
      /** Optional author avatar URL (sent as `icon_url`). Must be http(s). */
      iconUrl: httpEmbedUrl().optional(),
    })
    .optional(),
  /** Footer block shown at the bottom of the embed. */
  footer: z
    .object({
      /** Footer text (1–2048 characters, excluding leading/trailing whitespace). */
      text: boundedEmbedText(2048),
      /** Optional footer icon URL (sent as `icon_url`). Must be http(s). */
      iconUrl: httpEmbedUrl().optional(),
    })
    .optional(),
  /** Thumbnail image URL rendered at the top-right of the embed (sent as `thumbnail.url`). Must be http(s). */
  thumbnailUrl: httpEmbedUrl().optional(),
  /** Large image URL rendered at the bottom of the embed (sent as `image.url`). Must be http(s). */
  imageUrl: httpEmbedUrl().optional(),
  /** Up to 25 name/value fields. Discord allows at most 25 per embed. */
  fields: z
    .array(
      z.object({
        /** Field name (1–256 characters, excluding leading/trailing whitespace). */
        name: boundedEmbedText(256),
        /** Field value (1–1024 characters, excluding leading/trailing whitespace). */
        value: boundedEmbedText(1024),
        /** Whether the field renders inline next to other inline fields. */
        inline: z.boolean().optional(),
      }),
    )
    .max(25)
    .optional(),
});

/** Config accepted for one embed, before Zod defaults are applied. */
export type SendMessageEmbed = z.input<typeof EmbedSchema>;

/** Validated embed, with defaults applied. */
type Embed = z.output<typeof EmbedSchema>;

/** Discord's limit on the combined text length of all embeds in one message. */
const MAX_COMBINED_EMBED_CHARS = 6000;

/**
 * Sums the text Discord counts toward the 6000-character combined embed
 * limit: titles, descriptions, author names, footer text, and every field
 * name and value — each measured after trimming leading/trailing
 * whitespace, matching Discord's Embed Limits. URL-like fields do not count.
 */
function combinedEmbedTextLength(embeds: Embed[]): number {
  let total = 0;
  for (const embed of embeds) {
    total += embed.title?.trim().length ?? 0;
    total += embed.description?.trim().length ?? 0;
    total += embed.author?.name.trim().length ?? 0;
    total += embed.footer?.text.trim().length ?? 0;
    for (const field of embed.fields ?? []) {
      total += field.name.trim().length + field.value.trim().length;
    }
  }
  return total;
}

/** One mention kind `allowedMentions` may enable. */
const AllowedMentionSchema = z.enum(['users', 'roles', 'everyone']);

/** A mention kind accepted in `allowedMentions`. */
export type SendMessageAllowedMention = z.output<typeof AllowedMentionSchema>;

/**
 * Config for {@link SendMessageNode}. `webhookUrlEnv` is the NAME of an
 * environment variable — the webhook URL itself is never accepted in config.
 */
const SendMessageConfigSchema = z
  .object({
    /** Name of the environment variable holding the full webhook URL. Default `DISCORD_WEBHOOK_URL`. */
    webhookUrlEnv: z.string().min(1).default('DISCORD_WEBHOOK_URL'),
    /** Plain message text (1–2000 characters). At least one of `content`/`embeds` is required. */
    content: z.string().min(1).max(2000).optional(),
    /** Rich embeds (1–10; combined embed text at most 6000 characters). */
    embeds: z.array(EmbedSchema).min(1).max(10).optional(),
    /** Overrides the webhook's display name for this message (1–80 characters). */
    username: z.string().min(1).max(80).optional(),
    /** Overrides the webhook's avatar for this message. Must be an https URL. */
    avatarUrl: z
      .string()
      .url()
      .refine(value => {
        try {
          return new URL(value).protocol === 'https:';
        } catch {
          return false;
        }
      }, 'avatarUrl must be an https URL')
      .optional(),
    /**
     * Mention kinds Discord may ping for this message. Defaults to `[]` —
     * no pings — because workflow content is often interpolated from
     * external data and must never be able to raise an unexpected `@everyone`.
     */
    allowedMentions: z.array(AllowedMentionSchema).optional(),
  })
  .refine(config => config.content !== undefined || config.embeds !== undefined, {
    message: 'Provide at least one of "content" or "embeds"',
    path: ['content'],
  })
  .refine(
    config =>
      config.embeds === undefined ||
      combinedEmbedTextLength(config.embeds) <= MAX_COMBINED_EMBED_CHARS,
    {
      message: `Combined embed text must be at most ${MAX_COMBINED_EMBED_CHARS} characters (titles, descriptions, author names, footer text, and field names and values across all embeds)`,
      path: ['embeds'],
    },
  );

/** Config accepted by {@link SendMessageNode}, before defaults are applied. */
export type SendMessageConfig = z.input<typeof SendMessageConfigSchema>;

/** Validated config, with defaults applied. */
type ValidatedConfig = z.output<typeof SendMessageConfigSchema>;

/**
 * Config schema for the node. `defineConfig` turns Zod failures into
 * `NODE_CONFIG_INVALID` CogniPipeErrors.
 */
const SendMessageConfigDef = defineConfig(SendMessageConfigSchema);

/**
 * Parses config through {@link SendMessageConfigDef}, then strips the raw
 * `received` value `defineConfig` puts into error context.
 *
 * Why: `defineConfig` copies the failing field's raw value into
 * `context.received` — for this node's root refines (content-or-embeds,
 * combined embed length) that is the *entire* `content`/`embeds` subtree.
 * Workflow config is interpolated from external data, so a secret-shaped
 * string in those fields would otherwise be dumped whole into logs via
 * `context`/serialization while this node's contract is that config values
 * never leak through errors. The safe `path` and the (static) Zod message
 * are preserved; only `received` is removed. The code stays
 * `NODE_CONFIG_INVALID` — parse failures are never re-wrapped as execution
 * failures.
 */
function parseConfig(config: NodeConfig): ValidatedConfig {
  try {
    return SendMessageConfigDef.parse(config);
  } catch (err) {
    if (isCogniPipeError(err) && err.code === COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID) {
      const path = safeReadString(err.context, 'path');
      throw new CogniPipeError(err.message, {
        code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID,
        context: { path },
      });
    }
    throw err;
  }
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** Maximum characters of a Discord response body echoed into an error message. */
const MAX_ERROR_BODY_CHARS = 500;

/** Placeholder substituted for the webhook URL/token wherever text is sanitized. */
const REDACTED = '[redacted]';

/**
 * Marks a failure after the request was sent, when Discord may still have posted the message.
 * Every Discord send is a non-idempotent POST, so a blind retry could post it twice.
 */
const UNKNOWN_OUTCOME = { [OUTCOME_UNKNOWN_CONTEXT_KEY]: true } as const;

/**
 * Hosts Discord actually serves webhooks from. The check is exact (not a
 * suffix match), so lookalike hosts such as `discord.com.evil.example` fail.
 */
const ALLOWED_WEBHOOK_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'ptb.discord.com',
  'canary.discord.com',
]);

/**
 * Expected webhook path shape: `/api/webhooks/<digits>/<token>`. The token
 * segment is captured only to build the request URL — it is never included
 * in any error message, context, cause, log, or output.
 */
const WEBHOOK_PATH_PATTERN = /^\/api\/webhooks\/(\d+)\/([^/]+)$/;

/**
 * Accepted webhook token character set: unreserved URL characters (letters,
 * digits, `-`, `_`, `.`). Discord's documentation describes the token only
 * as a secure string and publishes no exhaustive charset, and widely used
 * clients (e.g. discord.py's `Webhook.from_url`, which accepts
 * `[A-Za-z0-9.\-_]{60,}`) admit dots — so dots are accepted here too rather
 * than risk rejecting a legitimate credential. Anything else (notably `%`
 * percent-encoding, whitespace, or control characters) is rejected rather
 * than interpreted, because an encoded token would make redaction
 * ambiguous: sources that decode or re-encode would produce forms an exact
 * substring redaction cannot match.
 */
const WEBHOOK_TOKEN_PATTERN = /^[A-Za-z0-9._-]+$/;

/**
 * A Discord snowflake ID as a decimal string (17–20 digits — the shape
 * discord.py and Discord's own documentation use). Never converted to a
 * JavaScript number: IDs exceed `Number.MAX_SAFE_INTEGER`, so numeric
 * conversion would silently corrupt them.
 */
const SNOWFLAKE_PATTERN = /^\d{17,20}$/;

/**
 * A valid environment variable NAME: a letter or underscore followed by
 * letters, digits, or underscores. Config values that fail this are never
 * echoed into errors — the most likely such mistake is pasting the webhook
 * URL itself into `webhookUrlEnv`, and echoing it would publish the
 * credential into logs.
 */
const ENV_VAR_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Structural webhook-path scrub for error text: catches transformed forms
 * of the credential path (rebuilt request URL with `?wait=true`, truncated
 * echoes, percent/JSON-escaped variants) that exact substring redaction of
 * the raw env value would miss. The whole `<id>/<token>` tail is replaced.
 */
const WEBHOOK_PATH_SCRUB_PATTERN = /api\/webhooks\/\d+(?:\/[^\s"']*)?/g;

/**
 * Sensitive values that must never appear in an error surface, in redaction
 * order: the rebuilt request URL, the raw env URL, then the bare token —
 * followed by the structural path scrub in {@link safeErrorText}.
 */
interface WebhookSecrets {
  /** The reconstructed request URL actually sent to fetch (with `?wait=true`). */
  requestUrl: string;
  /** The exact webhook URL string read from the environment. */
  url: string;
  /** Just the token segment of the URL path. */
  token: string;
}

/**
 * Prepares outside text (a response body, a network error) for an error
 * surface. Redaction runs strictly **before** truncation, so truncation can
 * never leave a partial secret behind: exact needles first (reconstructed
 * request URL, raw env URL, bare token), then a structural scrub of any
 * remaining `api/webhooks/<id>/<segment…>` path form (catches truncated,
 * re-encoded, or otherwise transformed echoes), then the result is bounded
 * to {@link MAX_ERROR_BODY_CHARS} characters.
 *
 * Known limit: a bare token *fragment* quoted in free prose (not in path
 * form) cannot be detected structurally; the JSON-parse path avoids this
 * class entirely by never attaching parser errors (see sendWebhookMessage).
 */
function safeErrorText(text: string, secrets: WebhookSecrets): string {
  // redactSecrets skips empty needles and merges overlapping matches (the full URL contains the
  // token), then the Discord-specific structural path scrub runs before the length bound.
  const redacted = redactSecrets(text, [secrets.requestUrl, secrets.url, secrets.token]).replace(
    WEBHOOK_PATH_SCRUB_PATTERN,
    `api/webhooks/${REDACTED}`,
  );
  return excerpt(redacted, MAX_ERROR_BODY_CHARS);
}

/**
 * Reads a property defensively: error objects from fetch/XHR stacks can be
 * cross-realm, proxied, or carry throwing getters. A throwing read yields
 * `undefined` instead of escaping as a raw error from inside our own error
 * construction.
 */
function safeReadProperty(err: unknown, key: string): unknown {
  try {
    if ((typeof err === 'object' && err !== null) || typeof err === 'function') {
      return (err as Record<string, unknown>)[key];
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Reads a string property defensively (see {@link safeReadProperty}). */
function safeReadString(err: unknown, key: string): string | undefined {
  const value = safeReadProperty(err, key);
  return typeof value === 'string' ? value : undefined;
}

/**
 * Allowlisted shape for copied `name`/`code` values: a plain identifier-ish
 * token. Anything else (including a redacted value) is dropped rather than
 * copied, so custom error properties can never reintroduce the credential
 * through enumerable `name`/`code` fields that `util.inspect` and
 * `JSON.stringify` surface.
 */
const SAFE_ERROR_PROPERTY_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** Sanitizes a candidate `name`/`code`, keeping it only if it fits the allowlist. */
function allowlistedErrorProperty(
  value: string | undefined,
  secrets: WebhookSecrets,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const scrubbed = safeErrorText(value, secrets);
  return SAFE_ERROR_PROPERTY_PATTERN.test(scrubbed) ? scrubbed : undefined;
}

/** Maximum cause-chain depth copied into a sanitized cause (cycle/deep-chain guard). */
const MAX_SANITIZED_CAUSE_DEPTH = 5;

/**
 * Builds a NEW Error (and, recursively, sanitized copies of its cause chain)
 * carrying only sanitized text plus allowlisted `name`/`code`. Arbitrary
 * enumerable properties and the original stack are never copied: attaching
 * the original error is unsafe here because fetch failures can embed the
 * request URL — i.e. the webhook credential — in their message, custom
 * properties, or stack, and `util.inspect` prints cause chains in full.
 * The fresh copy's stack contains only the sanitized message.
 */
function sanitizeCause(err: unknown, secrets: WebhookSecrets, depth = 0): Error | undefined {
  if (depth > MAX_SANITIZED_CAUSE_DEPTH) {
    return undefined;
  }
  // Works for Error instances and cross-realm/DOMException-like objects alike:
  // both carry string `message`/`name` properties read defensively above.
  const message = safeReadString(err, 'message');
  if (message === undefined) {
    return undefined;
  }

  const nestedRaw = safeReadProperty(err, 'cause');
  const nested =
    nestedRaw !== undefined && nestedRaw !== err
      ? sanitizeCause(nestedRaw, secrets, depth + 1)
      : undefined;

  const name = allowlistedErrorProperty(safeReadString(err, 'name'), secrets);
  const code =
    allowlistedErrorProperty(safeReadString(err, 'code'), secrets) ??
    (nested !== undefined ? safeReadString(nested, 'code') : undefined);

  const copy: Error & { code?: string } =
    nested !== undefined
      ? (new Error(safeErrorText(message, secrets), { cause: nested }) as Error & {
          code?: string;
        })
      : new Error(safeErrorText(message, secrets));
  if (name !== undefined) {
    copy.name = name;
  }
  if (code !== undefined) {
    copy.code = code;
  }
  return copy;
}

/** True when a fetch rejection represents our own 30s abort (or any AbortError). */
function isAbortError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) {
    return true;
  }
  // Cross-realm DOMException rejection (not necessarily `instanceof Error`
  // or `instanceof DOMException` in a Jest sandbox) — defensive name read.
  return safeReadString(err, 'name') === 'AbortError';
}

/** Maps a failure of `fetch()` or of reading the response body to a CogniPipeError. */
function toRequestError(
  err: unknown,
  signal: AbortSignal,
  secrets: WebhookSecrets,
): CogniPipeError {
  if (isAbortError(err, signal)) {
    return new CogniPipeError(`Discord webhook request timed out after ${DEFAULT_TIMEOUT_MS}ms.`, {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      context: { timeoutMs: DEFAULT_TIMEOUT_MS, ...UNKNOWN_OUTCOME },
      cause: sanitizeCause(err, secrets),
    });
  }
  // Defensive read: a hostile/throwing `message` getter must not escape
  // error construction as a raw error.
  let detail: string;
  if (typeof err === 'string') {
    detail = err;
  } else {
    const message = safeReadString(err, 'message');
    if (message !== undefined) {
      detail = message;
    } else {
      try {
        detail = String(err);
      } catch {
        detail = 'unknown error';
      }
    }
  }
  return new CogniPipeError(`Discord webhook request failed: ${safeErrorText(detail, secrets)}`, {
    code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
    context: isPreSendFailure(err) ? {} : { ...UNKNOWN_OUTCOME },
    cause: sanitizeCause(err, secrets),
  });
}

/**
 * Reads and validates the webhook URL from the environment variable named by
 * `webhookUrlEnv`. Every failure is a `NODE_CONFIG_INVALID` naming the
 * variable and the expectation — the URL and token are never echoed.
 *
 * An invalid identifier is rejected *without* echoing the supplied value:
 * the realistic cause is an operator pasting the webhook URL itself into
 * `webhookUrlEnv`, and interpolating it would publish the credential into
 * logs. Only values matching {@link ENV_VAR_NAME_PATTERN} (safe to show)
 * are ever named in an error. This check lives here, not in the Zod schema,
 * because `defineConfig()` would otherwise copy the failed value into
 * `context.received` (see `parseConfig`).
 */
function readWebhookUrl(webhookUrlEnv: string): { requestUrl: string; secrets: WebhookSecrets } {
  if (!ENV_VAR_NAME_PATTERN.test(webhookUrlEnv)) {
    throw new CogniPipeError(
      'Config field "webhookUrlEnv" must be the name of an environment variable (letters, digits, and underscores, not starting with a digit) — not a webhook URL or secret value. Store the webhook URL in that variable and reference it by name. The supplied value is never shown in errors.',
      {
        code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID,
        context: { path: 'webhookUrlEnv' },
      },
    );
  }

  const invalid = (expectation: string): CogniPipeError =>
    new CogniPipeError(
      `Environment variable "${webhookUrlEnv}" ${expectation} Expected a Discord webhook URL of the form https://discord.com/api/webhooks/<id>/<token>. The value is never shown in errors.`,
      {
        code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID,
        context: { webhookUrlEnv },
      },
    );

  // Operator policy (COGNIPIPE_ALLOWED_ENV_VARS), checked before the variable is even read.
  assertCredentialEnvAllowed(webhookUrlEnv, {
    nodeLabel: 'SendMessageNode',
    field: 'webhookUrlEnv',
  });

  // Own-property check: `process.env` inherits from Object.prototype, so a
  // plain lookup of e.g. "toString" would return a function instead of undefined.
  if (!Object.hasOwn(process.env, webhookUrlEnv)) {
    throw invalid('is not set.');
  }
  const rawValue = process.env[webhookUrlEnv];
  if (rawValue === undefined || rawValue.trim() === '') {
    throw invalid('is not set or is blank.');
  }
  const value = rawValue.trim();

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw invalid('does not contain a valid URL.');
  }

  const match = WEBHOOK_PATH_PATTERN.exec(parsed.pathname);
  // `parsed.port` is '' for the default https port (443), including an
  // explicitly written `:443`. Any other port is rejected: Discord serves
  // webhooks on 443 only, and the rebuild below must never send the
  // credential to a non-standard port on the host.
  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    !ALLOWED_WEBHOOK_HOSTS.has(parsed.hostname) ||
    match === null
  ) {
    throw invalid('does not contain a valid Discord webhook URL.');
  }

  const [, webhookId, token] = match;
  if (
    webhookId === undefined ||
    token === undefined ||
    token === '' ||
    !WEBHOOK_TOKEN_PATTERN.test(token)
  ) {
    throw invalid('does not contain a valid Discord webhook URL.');
  }

  // `thread_id` is the one query parameter preserved (Discord routes the
  // message into that thread inside the webhook's channel): it must be a
  // single valid snowflake when present. Every other query parameter and
  // any fragment is dropped by the rebuild below.
  const threadIds = parsed.searchParams.getAll('thread_id');
  let threadId: string | undefined;
  if (threadIds.length > 0) {
    const [only] = threadIds;
    if (threadIds.length !== 1 || only === undefined || !SNOWFLAKE_PATTERN.test(only)) {
      throw invalid('contains an invalid thread_id (expected a single numeric Discord thread ID).');
    }
    threadId = only;
  }

  // Rebuild the request URL from validated parts only: `wait=true` asks
  // Discord to return the created message (HTTP 200) instead of an empty
  // 204, and a validated `thread_id` is preserved alongside it. All other
  // query parameters, hashes, and userinfo from the env value are dropped.
  const query = threadId !== undefined ? `wait=true&thread_id=${threadId}` : 'wait=true';
  const requestUrl = `${parsed.origin}/api/webhooks/${webhookId}/${token}?${query}`;
  // Operator policy (COGNIPIPE_ALLOWED_HOSTS). Only the host name can appear in its error.
  assertCredentialHostAllowed(parsed.origin, {
    nodeLabel: 'SendMessageNode',
    field: 'webhookUrlEnv',
  });
  const secrets: WebhookSecrets = { requestUrl, url: value, token };
  return { requestUrl, secrets };
}

/**
 * Maps one validated embed to Discord's wire format (snake_case), omitting
 * keys whose value is undefined.
 */
function toDiscordEmbed(embed: Embed): Record<string, unknown> {
  const wire: Record<string, unknown> = {};
  if (embed.title !== undefined) wire.title = embed.title;
  if (embed.description !== undefined) wire.description = embed.description;
  if (embed.url !== undefined) wire.url = embed.url;
  if (embed.color !== undefined) wire.color = embed.color;
  if (embed.timestamp !== undefined) wire.timestamp = embed.timestamp;
  if (embed.author !== undefined) {
    const author: Record<string, unknown> = { name: embed.author.name };
    if (embed.author.url !== undefined) author.url = embed.author.url;
    if (embed.author.iconUrl !== undefined) author.icon_url = embed.author.iconUrl;
    wire.author = author;
  }
  if (embed.footer !== undefined) {
    const footer: Record<string, unknown> = { text: embed.footer.text };
    if (embed.footer.iconUrl !== undefined) footer.icon_url = embed.footer.iconUrl;
    wire.footer = footer;
  }
  if (embed.thumbnailUrl !== undefined) wire.thumbnail = { url: embed.thumbnailUrl };
  if (embed.imageUrl !== undefined) wire.image = { url: embed.imageUrl };
  if (embed.fields !== undefined) {
    wire.fields = embed.fields.map(field => {
      const wireField: Record<string, unknown> = { name: field.name, value: field.value };
      if (field.inline !== undefined) wireField.inline = field.inline;
      return wireField;
    });
  }
  return wire;
}

/**
 * Builds the JSON request body. `allowed_mentions.parse` is ALWAYS sent —
 * defaulting to `[]` — because omitting it would let Discord ping
 * `@everyone`/users/roles on interpolated workflow content. Only the kinds
 * listed in `allowedMentions` are enabled.
 */
function buildRequestBody(cfg: ValidatedConfig): Record<string, unknown> {
  const body: Record<string, unknown> = {
    allowed_mentions: { parse: cfg.allowedMentions ?? [] },
  };
  if (cfg.content !== undefined) body.content = cfg.content;
  if (cfg.embeds !== undefined) body.embeds = cfg.embeds.map(toDiscordEmbed);
  if (cfg.username !== undefined) body.username = cfg.username;
  if (cfg.avatarUrl !== undefined) body.avatar_url = cfg.avatarUrl;
  return body;
}

/** Narrows unknown JSON to a plain record, or `undefined` for anything else. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Extracts Discord's own `message` from an error body, falling back to the raw (sanitized) text. */
function describeErrorBody(bodyText: string, secrets: WebhookSecrets): string {
  try {
    const message = asRecord(JSON.parse(bodyText) as unknown)?.message;
    if (typeof message === 'string') {
      return safeErrorText(message, secrets);
    }
  } catch {
    // Not JSON (a proxy error page, say) — fall through to the raw text.
  }
  return safeErrorText(bodyText, secrets);
}

/**
 * Extracts `retry_after` (seconds) from a 429 JSON body, or `undefined` when
 * absent, non-numeric, negative, or non-finite.
 */
function parseRetryAfter(bodyText: string): number | undefined {
  try {
    const retryAfter = asRecord(JSON.parse(bodyText) as unknown)?.retry_after;
    if (typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter >= 0) {
      return retryAfter;
    }
  } catch {
    // Not JSON — no retry_after to surface.
  }
  return undefined;
}

/**
 * Sends one webhook message and validates Discord's response. All HTTP,
 * timeout, redirect, and error-body handling lives here so it cannot drift.
 */
async function sendWebhookMessage(cfg: ValidatedConfig): Promise<SendMessageNodeOutput> {
  const { requestUrl, secrets } = readWebhookUrl(cfg.webhookUrlEnv);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

  let response: Response;
  let responseText: string;

  try {
    try {
      response = await fetch(requestUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildRequestBody(cfg)),
        signal: controller.signal,
        // Never follow a redirect: it would re-send the webhook credential
        // (and the message body) to wherever the redirect points.
        redirect: 'manual',
      });
    } catch (err) {
      throw toRequestError(err, controller.signal, secrets);
    }
    try {
      // Read the body while the timeout is still armed so a stalled body can't hang the step.
      responseText = await response.text();
    } catch (err) {
      // On an error status the status already says what happened (a 401 is a definite
      // rejection), even if the body then stalled until the timeout.
      if (response.ok) {
        throw toRequestError(err, controller.signal, secrets);
      }
      responseText = '[response body could not be read]';
    }
  } finally {
    clearTimeout(timeoutId);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new CogniPipeError(
      'Discord webhook request was redirected. Refusing to follow a redirect so the webhook credential stays with Discord.',
      {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: { status: response.status },
      },
    );
  }

  if (response.status === 429) {
    const retryAfterSeconds = parseRetryAfter(responseText);

    if (retryAfterSeconds !== undefined) {
      throw new CogniPipeError(
        `Discord rate limit exceeded (HTTP 429). Discord asks you to retry after ${retryAfterSeconds} seconds. This node does not retry automatically.`,
        {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          context: { status: 429, retryAfterSeconds },
        },
      );
    }

    throw new CogniPipeError(
      'Discord rate limit exceeded (HTTP 429). Retry later. This node does not retry automatically.',
      {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: { status: 429, retryAfterSeconds: null },
      },
    );
  }

  if (!response.ok) {
    const detail = describeErrorBody(responseText, secrets);
    const hint =
      response.status === 401 || response.status === 404
        ? ` Hint: the webhook may have been deleted or its token is wrong — recreate the webhook in Discord and update the "${cfg.webhookUrlEnv}" environment variable.`
        : '';
    throw new CogniPipeError(
      `Discord webhook request failed with HTTP ${response.status}: ${detail}.${hint}`,
      {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        // A 5xx may have been produced after Discord had already stored the message.
        context: { status: response.status, ...(response.status >= 500 ? UNKNOWN_OUTCOME : {}) },
      },
    );
  }

  // A successful status with no body (e.g. Discord ignoring `?wait=true`
  // and answering 204) is NOT malformed JSON — there is no JSON to parse.
  // The message may already have been posted, so say so explicitly instead
  // of inviting a blind retry that could duplicate it.
  if (responseText.trim() === '') {
    throw new CogniPipeError(
      'Discord returned an empty successful response (no message object). The message may have been posted; check the channel before retrying to avoid a duplicate.',
      {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: { status: response.status, ...UNKNOWN_OUTCOME },
      },
    );
  }

  let data: unknown;
  try {
    data = JSON.parse(responseText) as unknown;
  } catch {
    // Deliberately NOT attaching the parser error and NOT excerpting the
    // body: V8's message embeds a snippet of the body, and even a redacted
    // excerpt can retain a fragment of a credential if the body echoed one
    // outside a webhook path (redaction matches whole paths/tokens, not
    // arbitrary fragments). Static message + static cause keep every
    // surface clean; only the HTTP status is surfaced.
    throw new CogniPipeError('Discord returned a response that could not be parsed as JSON.', {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      context: { status: response.status, ...UNKNOWN_OUTCOME },
      cause: new Error('Discord response body is not valid JSON.'),
    });
  }

  const result = asRecord(data);
  if (result === undefined) {
    throw new CogniPipeError('Discord returned an unexpected response (expected a JSON object).', {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      context: {
        status: response.status,
        body: safeErrorText(responseText, secrets),
        ...UNKNOWN_OUTCOME,
      },
    });
  }

  const { id, channel_id: channelId } = result;
  // Both must be valid decimal snowflake strings (checked as strings,
  // never converted to numbers — snowflakes exceed MAX_SAFE_INTEGER). A
  // malformed value would otherwise be stored as an unusable downstream
  // reference by the executor.
  if (
    typeof id !== 'string' ||
    !SNOWFLAKE_PATTERN.test(id) ||
    typeof channelId !== 'string' ||
    !SNOWFLAKE_PATTERN.test(channelId)
  ) {
    throw new CogniPipeError(
      'Discord returned an incomplete response: expected string "id" and "channel_id" fields.',
      {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: {
          status: response.status,
          body: safeErrorText(responseText, secrets),
          ...UNKNOWN_OUTCOME,
        },
      },
    );
  }

  return { ok: true, messageId: id, channelId };
}

/**
 * Discord webhook node.
 * Posts `content` and/or rich `embeds` to the channel behind the webhook URL
 * stored in the environment variable named by `webhookUrlEnv` (default
 * `DISCORD_WEBHOOK_URL`). The webhook URL is a credential and is never
 * accepted in config.
 *
 * @example
 * ```yaml
 * steps:
 *   - name: notify-discord
 *     uses: '@cognipipe/node-discord'
 *     config:
 *       content: 'Deployment complete!'
 * ```
 *
 * @example
 * ```yaml
 * steps:
 *   - name: release-notes
 *     uses: '@cognipipe/node-discord'
 *     config:
 *       embeds:
 *         - title: 'v1.2.0 released'
 *           description: 'See the changelog for details.'
 *           color: 5814783
 * ```
 */
@CogniNode({ type: '@cognipipe/node-discord', version: '1.0.0' })
export class SendMessageNode extends BaseNode {
  async execute(config: NodeConfig, _ctx: IExecutionContext): Promise<SendMessageNodeOutput> {
    const cfg = parseConfig(config);
    return sendWebhookMessage(cfg);
  }
}
