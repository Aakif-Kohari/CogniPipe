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
import type { AiProviderConfig } from '@cognipipe/types';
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

/** Config schema for EmbeddingNode. */
const EmbeddingConfigSchema = z.object({
  provider: z.string().default('openai'),
  apiKeyEnv: z.string().min(1).default('OPENAI_API_KEY'),
  model: z.enum(['text-embedding-3-small', 'text-embedding-3-large']),
  baseUrl: z.string().url().optional(),
  /** Text to embed. */
  input: z.string().min(1, 'input must be a non-empty string'),
  /** Opt-in: retry HTTP 429 responses with backoff. Omit to fail on the first 429. */
  rateLimitPolicy: RateLimitPolicySchema.optional(),
});

/** Runtime-validated config parser. */
const EmbeddingConfigParser = defineConfig(EmbeddingConfigSchema);

/** Runtime-validated config, inferred from the Zod schema above. */
export type EmbeddingConfig = z.input<typeof EmbeddingConfigSchema>;

/** Compile-time config contract for OpenAI embeddings. */
export interface EmbeddingNodeConfig extends AiProviderConfig {
  model: 'text-embedding-3-small' | 'text-embedding-3-large';
  /** Text to embed. */
  input: string;
}

/**
 * Output for EmbeddingNode. Does NOT use AiNodeOutput.content for vectors —
 * `content` is intentionally undefined, and the vector lives in `embedding`
 * because embedding dimensions vary by model.
 */
export interface EmbeddingNodeOutput extends NodeOutput {
  content?: undefined;
  /** The embedding vector — length depends on the model used. */
  embedding: number[];
  aiMeta: {
    inputTokens: number;
    outputTokens: 0;
    totalTokens: number;
    latencyMs: number;
    modelUsed: string;
    providerUrlUsed: string;
    retryCount: number;
    fallbackUsed: false;
    completionReason: 'success';
  };
}

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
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

/** Shape of a successful OpenAI Embeddings API response. */
interface OpenAiEmbeddingResponse {
  data: Array<{ embedding: number[] }>;
  model: string;
  usage: {
    prompt_tokens: number;
    total_tokens: number;
  };
}

/**
 * OpenAI Embeddings node.
 * Supports text-embedding-3-small and text-embedding-3-large. Reads the API key
 * from process.env[config.apiKeyEnv] — never accepts the key directly in config.
 *
 * @example
 * ```yaml
 * steps:
 *   - name: embed-query
 *     uses: '@cognipipe/node-openai-embedding'
 *     config:
 *       model: text-embedding-3-small
 *       input: 'Search query text'
 *       apiKeyEnv: OPENAI_API_KEY
 * ```
 */
@CogniNode({ type: '@cognipipe/node-openai-embedding', version: '1.0.0' })
export class EmbeddingNode extends BaseNode {
  async execute(config: NodeConfig, _ctx: IExecutionContext): Promise<EmbeddingNodeOutput> {
    const cfg = EmbeddingConfigParser.parse(config);

    const baseUrl = cfg.baseUrl ?? DEFAULT_BASE_URL;

    const { protocol, username, password, host } = new URL(baseUrl);
    if (username !== '' || password !== '') {
      // The value is deliberately not echoed: it holds a credential.
      throw new CogniPipeError(
        'EmbeddingNode baseUrl must not contain a username or password. Remove the "user:password@" part.',
        { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID },
      );
    }
    if (protocol !== 'https:') {
      // Only the protocol is echoed: the rest of the URL can carry a key in its query string.
      throw new CogniPipeError(
        `EmbeddingNode requires an https:// baseUrl to avoid sending the API key over cleartext. Got protocol "${protocol}". Insecure local gateways are not supported in v1.`,
        { code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID, context: { protocol } },
      );
    }

    assertCredentialHostAllowed(baseUrl, { nodeLabel: 'EmbeddingNode', field: 'baseUrl' });

    // Operator policy (COGNIPIPE_ALLOWED_ENV_VARS), checked before the variable is even read.
    assertCredentialEnvAllowed(cfg.apiKeyEnv, { nodeLabel: 'EmbeddingNode', field: 'apiKeyEnv' });

    const apiKey = readHeaderSafeCredential(
      process.env[cfg.apiKeyEnv],
      cfg.apiKeyEnv,
      'EmbeddingNode',
    );
    if (!apiKey) {
      throw new CogniPipeError(
        `Environment variable "${cfg.apiKeyEnv}" is not set. EmbeddingNode requires an OpenAI API key.`,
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
          response = await fetch(buildEndpointUrl(baseUrl, 'embeddings'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model: cfg.model,
              input: cfg.input,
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
              `OpenAI API request timed out after ${DEFAULT_TIMEOUT_MS}ms.`,
              {
                code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
                context: { host, timeout: DEFAULT_TIMEOUT_MS, ...UNKNOWN_OUTCOME },
              },
            );
          }
          throw new CogniPipeError(
            `OpenAI API request failed: ${boundedErrorText(err instanceof Error ? err.message : String(err), secrets)}`,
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
            `OpenAI API responded with a redirect (HTTP ${response.status}); redirects are not followed.`,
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

          const message = `OpenAI API returned ${response.status}: ${boundedErrorText(errBody, secrets)}`;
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
              `OpenAI API request timed out after ${DEFAULT_TIMEOUT_MS}ms.`,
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
              ? 'OpenAI API returned a response that could not be parsed as JSON.'
              : `OpenAI API returned a response that could not be parsed as JSON: ${boundedErrorText(err instanceof Error ? err.message : String(err), secrets)}`,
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

    const maybe = rawData as Partial<OpenAiEmbeddingResponse> | null;
    const embedding = maybe?.data?.[0]?.embedding;
    if (
      !maybe ||
      typeof maybe !== 'object' ||
      !Array.isArray(maybe.data) ||
      maybe.data.length === 0 ||
      !Array.isArray(embedding) ||
      embedding.length === 0 ||
      !embedding.every(value => typeof value === 'number') ||
      typeof maybe.model !== 'string' ||
      typeof maybe.usage?.prompt_tokens !== 'number' ||
      typeof maybe.usage?.total_tokens !== 'number' ||
      maybe.usage.total_tokens !== maybe.usage.prompt_tokens
    ) {
      throw new CogniPipeError(
        'OpenAI API returned an incomplete or malformed embedding response.',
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

    const data = maybe as OpenAiEmbeddingResponse;
    const embeddingVector = embedding as number[];
    const latencyMs = Date.now() - startTime;

    return {
      content: undefined,
      embedding: embeddingVector,
      aiMeta: {
        inputTokens: data.usage.prompt_tokens,
        outputTokens: 0,
        totalTokens: data.usage.total_tokens,
        latencyMs,
        modelUsed: data.model,
        providerUrlUsed: baseUrl,
        retryCount: attempts - 1,
        fallbackUsed: false,
        completionReason: 'success',
      },
    };
  }
}
