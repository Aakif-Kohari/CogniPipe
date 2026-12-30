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
import type { IExecutionContext, NodeConfig } from '@cognipipe/types';
import type { AiProviderConfig, AiNodeOutput } from '@cognipipe/types';
import {
  CogniPipeError,
  COGNIPIPE_ERROR_CODES,
  boundedErrorText,
  describeReceived,
  MAX_RECEIVED_STRING_CHARS,
  OUTCOME_UNKNOWN_CONTEXT_KEY,
  isPreSendFailure,
  sanitizeCause,
} from '@cognipipe/core';
import { URL } from 'node:url';
import { z } from 'zod';

/**
 * Config schema for ClaudeNode.
 * Mirrors the shared `AiProviderConfig` fields (provider, apiKeyEnv, model,
 * baseUrl, streaming, maxTokens, temperature) at runtime via Zod, and adds one
 * chat-specific field (`prompt`). See `ClaudeNodeConfig` below for the
 * compile-time contract against `AiProviderConfig` — Anthropic-specific
 * fields are additive only, no shared field is redefined with different
 * semantics.
 *
 * Two bounds differ deliberately from `node-openai`'s `ChatCompletionConfigSchema`
 * and must NOT be copied from it verbatim:
 * - `maxTokens` defaults to 1024 (and is always sent) because Anthropic's
 *   Messages API requires `max_tokens` on every request and returns a 400
 *   without it — OpenAI's is optional.
 * - `temperature`'s valid range is 0–1, not OpenAI's 0–2.
 *
 * `streaming` is inherited from `AiProviderConfig` but, like
 * `ChatCompletionConfigSchema`, is intentionally left out of this schema:
 * Anthropic's Messages API also returns Server-Sent Events for streaming
 * requests, and this node doesn't yet aggregate them into a single
 * `AiNodeOutput` either. The `execute()` streaming guard below throws before
 * any request is sent if a caller requests it anyway.
 */
const ClaudeConfigSchema = z
  .object({
    provider: z.string().default('anthropic'),
    apiKeyEnv: z.string().min(1).default('ANTHROPIC_API_KEY'),
    model: z.enum(['claude-sonnet-5', 'claude-haiku-4-5-20251001']),
    baseUrl: z.string().url().optional(),
    streaming: z.boolean().default(false),
    // Anthropic REQUIRES max_tokens on every request — the API 400s without
    // it. OpenAI's equivalent field is optional; do not drop this default
    // when copying this node's structure elsewhere.
    maxTokens: z.number().int().positive().default(1024),
    // Anthropic's valid range is 0–1, NOT OpenAI's 0–2.
    temperature: z.number().min(0).max(1).optional(),
    /** Chat-specific: the prompt sent to the model. */
    prompt: z.string().min(1, 'prompt must be a non-empty string'),
    /** Opt-in: retry HTTP 429 responses with backoff. Omit to fail on the first 429. */
    rateLimitPolicy: RateLimitPolicySchema.optional(),
  })
  // The API answers 400 to any other temperature on this model, so say so before calling it.
  .refine(
    cfg =>
      cfg.model !== 'claude-sonnet-5' || cfg.temperature === undefined || cfg.temperature === 1,
    {
      path: ['temperature'],
      message: 'claude-sonnet-5 does not accept a temperature other than 1. Remove temperature',
    },
  );

/** Runtime-validated config parser. */
const ClaudeConfigParser = defineConfig(ClaudeConfigSchema);

/** Runtime-validated config, inferred from the Zod schema above. */
export type ClaudeConfig = z.input<typeof ClaudeConfigSchema>;

/**
 * Compile-time config contract for this node, following the pattern
 * documented in `AiProviderConfig`'s own JSDoc (`packages/types/src/ai-provider.types.ts`):
 * extend the shared interface, add only what's new.
 */
export interface ClaudeNodeConfig extends AiProviderConfig {
  /** Chat-specific: the prompt sent to the model. */
  prompt: string;
}

const DEFAULT_BASE_URL = 'https://api.anthropic.com/v1';
const ANTHROPIC_API_VERSION = '2023-06-01';
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Marks a failure after the request was sent: the provider may have processed (and billed) it, so
 * re-running the step can repeat the call.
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

/** Shape of a successful Anthropic Messages API response. */
interface AnthropicMessageResponse {
  content: Array<{ type: string; text: string }>;
  model: string;
  // Anthropic reports input/output tokens separately and never returns a
  // total_tokens field — see AiExecutionMetadata's JSDoc. totalTokens is
  // computed below, not read off this response.
  stop_reason?: string;
  usage: { input_tokens: number; output_tokens: number };
}

/**
 * Anthropic Messages API node.
 * Supports claude-sonnet-5 and claude-haiku-4-5-20251001. Reads the
 * API key from process.env[config.apiKeyEnv] — never accepts the key
 * directly in config.
 *
 * @example
 * ```yaml
 * steps:
 *   - name: fetch-data
 *     uses: '@cognipipe/node-http'
 *     config:
 *       url: 'https://example.com/data'
 *   - name: summarize
 *     uses: '@cognipipe/node-anthropic'
 *     dependsOn: ['fetch-data']
 *     config:
 *       model: claude-sonnet-5
 *       prompt: 'Summarize: {{ steps.fetch-data.output.body }}'
 *       apiKeyEnv: ANTHROPIC_API_KEY
 * ```
 */
@CogniNode({ type: '@cognipipe/node-anthropic', version: '1.0.0' })
export class ClaudeNode extends BaseNode {
  async execute(config: NodeConfig, _ctx: IExecutionContext): Promise<AiNodeOutput> {
    const cfg = ClaudeConfigParser.parse(config);

    const baseUrl = cfg.baseUrl ?? DEFAULT_BASE_URL;

    const { protocol, username, password, host } = new URL(baseUrl);
    if (username !== '' || password !== '') {
      // The value is deliberately not echoed: it holds a credential.
      throw new CogniPipeError(
        'ClaudeNode baseUrl must not contain a username or password. Remove the "user:password@" part.',
        { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID },
      );
    }
    if (protocol !== 'https:') {
      // Only the protocol is echoed: the rest of the URL can carry a key in its query string.
      throw new CogniPipeError(
        `ClaudeNode requires an https:// baseUrl to avoid sending the API key over cleartext. Got protocol "${protocol}". Insecure local gateways are not supported in v1.`,
        { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID, context: { protocol } },
      );
    }

    // `streaming` is not in ClaudeConfigSchema, so a caller-supplied value
    // is read straight off the raw, pre-validation config — the same way
    // ChatCompletionNode guards it. See the schema's JSDoc above for why
    // this isn't implemented yet.
    if ((config as { streaming?: unknown }).streaming) {
      throw new CogniPipeError(
        'ClaudeNode does not yet support streaming responses. Set streaming to false (or omit it) until SSE aggregation is implemented.',
        { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID, context: { streaming: true } },
      );
    }

    assertCredentialHostAllowed(baseUrl, { nodeLabel: 'ClaudeNode', field: 'baseUrl' });

    // Operator policy (COGNIPIPE_ALLOWED_ENV_VARS), checked before the variable is even read.
    assertCredentialEnvAllowed(cfg.apiKeyEnv, { nodeLabel: 'ClaudeNode', field: 'apiKeyEnv' });

    const apiKey = readHeaderSafeCredential(
      process.env[cfg.apiKeyEnv],
      cfg.apiKeyEnv,
      'ClaudeNode',
    );
    if (!apiKey) {
      throw new CogniPipeError(
        `Environment variable "${cfg.apiKeyEnv}" is not set. ClaudeNode requires an Anthropic API key.`,
        { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID, context: { apiKeyEnv: cfg.apiKeyEnv } },
      );
    }

    const secrets = [apiKey];
    const startTime = Date.now();
    // Requests made so far. aiMeta.retryCount is attempts - 1, so it stays 0 unless a 429 was retried.
    let attempts = 0;

    const sendRequest = async (): Promise<unknown> => {
      attempts += 1;
      // A fresh controller and deadline per attempt, so a retry is not born already expired.
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

      let response: Response;

      try {
        try {
          response = await fetch(buildEndpointUrl(baseUrl, 'messages'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              // Anthropic uses x-api-key, NOT "Authorization: Bearer".
              'x-api-key': apiKey,
              // REQUIRED on every request — Anthropic has no equivalent of
              // OpenAI's version-less endpoint.
              'anthropic-version': ANTHROPIC_API_VERSION,
            },
            body: JSON.stringify({
              model: cfg.model,
              max_tokens: cfg.maxTokens, // Anthropic requires this
              temperature: cfg.temperature,
              messages: [{ role: 'user', content: cfg.prompt }],
            }),
            // An API endpoint has no reason to redirect. 'manual' lets this node reject the 3xx
            // explicitly: with 'error', fetch throws a generic TypeError before the status is
            // visible, which would be misreported as an unknown-outcome write.
            redirect: 'manual',
            signal: controller.signal,
          });
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            throw new CogniPipeError(
              `Anthropic API request timed out after ${DEFAULT_TIMEOUT_MS}ms.`,
              {
                code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
                context: { host, timeout: DEFAULT_TIMEOUT_MS, ...UNKNOWN_OUTCOME },
              },
            );
          }
          throw new CogniPipeError(
            `Anthropic API request failed: ${boundedErrorText(err instanceof Error ? err.message : String(err), secrets)}`,
            {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: isPreSendFailure(err) ? {} : { ...UNKNOWN_OUTCOME },
              cause: sanitizeCause(err, secrets),
            },
          );
        }

        if (response.status >= 300 && response.status < 400) {
          try {
            void response.body?.cancel().catch(() => undefined);
          } catch {
            // An already-consumed or mocked stream can throw here; there is nothing to recover.
          }
          throw new CogniPipeError(
            `Anthropic API responded with a redirect (HTTP ${response.status}); redirects are not followed.`,
            {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: { status: response.status },
            },
          );
        }

        if (!response.ok) {
          let errBody: string;
          try {
            errBody = await response.text();
          } catch {
            // The status is what matters: a 429 must stay retryable and a 401 is a definite
            // rejection, even when the body then failed or stalled until the timeout.
            errBody = '[response body could not be read]';
          }

          const message = `Anthropic API returned ${response.status}: ${boundedErrorText(errBody, secrets)}`;
          // Only when the operator opted in with rateLimitPolicy; otherwise a 429 is an ordinary failure.
          if (response.status === 429 && cfg.rateLimitPolicy !== undefined) {
            throw new RateLimitError(message, response.headers.get('retry-after'));
          }
          throw new CogniPipeError(message, {
            code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
            context: {
              status: response.status,
              ...(response.status >= 500 ? UNKNOWN_OUTCOME : {}),
            },
          });
        }

        try {
          return await response.json();
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            throw new CogniPipeError(
              `Anthropic API request timed out after ${DEFAULT_TIMEOUT_MS}ms.`,
              {
                code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
                context: { host, timeout: DEFAULT_TIMEOUT_MS, ...UNKNOWN_OUTCOME },
              },
            );
          }
          // V8's SyntaxError quotes a snippet of the body, which can hold a PARTIAL key that
          // exact-match redaction cannot remove, so parser text is never echoed. Checked by name
          // (not instanceof) so a SyntaxError from another realm is caught too.
          const isSyntaxError = (Object(err) as { name?: unknown }).name === 'SyntaxError';
          throw new CogniPipeError(
            isSyntaxError
              ? 'Anthropic API returned a response that could not be parsed as JSON.'
              : `Anthropic API returned a response that could not be parsed as JSON: ${boundedErrorText(err instanceof Error ? err.message : String(err), secrets)}`,
            {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: { ...UNKNOWN_OUTCOME },
              cause: isSyntaxError
                ? Object.assign(new Error('Response body was not valid JSON.'), {
                    name: 'SyntaxError',
                  })
                : sanitizeCause(err, secrets),
            },
          );
        }
      } finally {
        clearTimeout(timeoutId);
      }
    };

    const rawData =
      cfg.rateLimitPolicy === undefined
        ? await sendRequest()
        : await RetryManager.execute(sendRequest, cfg.rateLimitPolicy);

    const maybe = rawData as Partial<AnthropicMessageResponse> | null;

    // Checked first: a reply cut off at the limit can hold partial text, or no text at all.
    if (maybe?.stop_reason === 'max_tokens') {
      throw new CogniPipeError(
        `Anthropic stopped at maxTokens (${cfg.maxTokens}) before the reply was complete. Raise maxTokens; on claude-sonnet-5, thinking counts toward it.`,
        {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          // The same request would hit the same limit, and every attempt is billed.
          context: { maxTokens: cfg.maxTokens, retryable: false },
        },
      );
    }
    if (
      !maybe ||
      typeof maybe !== 'object' ||
      !Array.isArray(maybe.content) ||
      maybe.content.length === 0 ||
      typeof maybe.model !== 'string' ||
      typeof maybe.usage?.input_tokens !== 'number' ||
      typeof maybe.usage?.output_tokens !== 'number'
    ) {
      throw new CogniPipeError(
        'Anthropic API returned an incomplete or malformed messages response.',
        {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          context: {
            // A bare JSON string is provider-controlled text that could echo the key.
            body:
              typeof rawData === 'string'
                ? boundedErrorText(rawData, secrets, MAX_RECEIVED_STRING_CHARS)
                : describeReceived(rawData),
            ...UNKNOWN_OUTCOME,
          },
        },
      );
    }

    const data = maybe as AnthropicMessageResponse;
    const textBlock = data.content.find(block => block?.type === 'text');

    // Fail loudly when the model returns only tool-use/refusal blocks (no text content).
    if (textBlock === undefined || typeof textBlock.text !== 'string') {
      throw new CogniPipeError(
        'Anthropic API returned no text content block (the response may contain only tool-use or refusal blocks).',
        {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          // Provider-controlled strings: bounded, and capped in number.
          context: {
            blockTypes: data.content
              .slice(0, 10)
              .map(block =>
                typeof block?.type === 'string'
                  ? boundedErrorText(block.type, secrets, 40)
                  : '[non-string type]',
              ),
            // HTTP 200: the provider processed (and billed) the call; only its text was unusable.
            ...UNKNOWN_OUTCOME,
          },
        },
      );
    }

    const latencyMs = Date.now() - startTime;

    const inputTokens = data.usage.input_tokens;
    const outputTokens = data.usage.output_tokens;

    return {
      content: textBlock.text,
      aiMeta: {
        // Anthropic's usage.* -> aiMeta.* per AiExecutionMetadata JSDoc.
        // totalTokens is COMPUTED as inputTokens + outputTokens — Anthropic
        // never returns a total_tokens field, unlike OpenAI where it's used
        // as-is. Do not copy node-openai's passthrough here.
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens, // COMPUTED — Anthropic never returns total_tokens directly
        latencyMs,
        modelUsed: data.model,
        providerUrlUsed: baseUrl,
        // Retries performed: 0 unless the opt-in rateLimitPolicy retried a 429.
        // No fallback chain is implemented, so fallbackUsed stays false.
        retryCount: attempts - 1,
        fallbackUsed: false,
        completionReason: 'success',
      },
    };
  }
}
