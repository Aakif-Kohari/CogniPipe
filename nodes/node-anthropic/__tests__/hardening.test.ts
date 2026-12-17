import { ClaudeNode } from '../src/index';
import { CogniPipeError, isCogniPipeError, COGNIPIPE_ERROR_CODES } from '@cognipipe/core';
import type { IExecutionContext, NodeConfig } from '@cognipipe/types';

/**
 * Credential allow-list, no-redirect, scrubbed/bounded errors and opt-in 429 retries for
 * ClaudeNode. Kept apart from the existing suite, which stays untouched as the
 * backward-compatibility baseline.
 */

interface NodeUnderTest {
  execute(config: NodeConfig, ctx: IExecutionContext): Promise<unknown>;
}

interface Case {
  name: string;
  label: string;
  makeNode: () => NodeUnderTest;
  config: NodeConfig;
  success: unknown;
  keyEnv: string;
  defaultHost: string;
  /** An object the node's response check rejects as malformed. */
  malformed: unknown;
}

const cases: Case[] = [
  {
    name: 'ClaudeNode',
    label: 'Anthropic',
    makeNode: () => new ClaudeNode(),
    config: { model: 'claude-sonnet-5', prompt: 'Hello' } as NodeConfig,
    success: {
      content: [{ type: 'text', text: 'Hi there' }],
      model: 'claude-sonnet-5',
      usage: { input_tokens: 10, output_tokens: 5 },
    },
    keyEnv: 'ANTHROPIC_API_KEY',
    defaultHost: 'api.anthropic.com',
    malformed: { content: [], padding: 'x'.repeat(10_000) },
  },
];

const ORIGINAL_ENV = process.env;
const mockCtx = {} as IExecutionContext;
const KEY = 'sk-test-0123456789abcdef';

function mockRes({
  status = 200,
  body = {},
  headers = {},
  text,
}: {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  text?: () => Promise<string>;
} = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
    text: text ?? (async () => (typeof body === 'string' ? body : JSON.stringify(body))),
  } as unknown as Response;
}

function queueFetch(...outcomes: Array<Response | Error>): jest.Mock {
  const fn = jest.fn();
  for (const outcome of outcomes) {
    if (outcome instanceof Error) {
      fn.mockRejectedValueOnce(outcome);
    } else {
      fn.mockResolvedValueOnce(outcome);
    }
  }
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

async function failure(
  testCase: Case,
  config: NodeConfig = testCase.config,
): Promise<CogniPipeError> {
  try {
    await testCase.makeNode().execute(config, mockCtx);
  } catch (err) {
    if (isCogniPipeError(err)) {
      return err;
    }
    throw err;
  }
  throw new Error('Expected execute() to throw');
}

function retryCountOf(result: unknown): number {
  return (result as { aiMeta: { retryCount: number } }).aiMeta.retryCount;
}

describe.each(cases)('$name hardening', testCase => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, [testCase.keyEnv]: KEY };
    delete process.env['COGNIPIPE_ALLOWED_ENV_VARS'];
    delete process.env['COGNIPIPE_ALLOWED_HOSTS'];
    jest.resetAllMocks();
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  describe('credential allow-list', () => {
    it('refuses to read an apiKeyEnv that the operator has not listed, and sends nothing', async () => {
      process.env['COGNIPIPE_ALLOWED_ENV_VARS'] = 'SOMETHING_ELSE';
      const fetchMock = queueFetch(mockRes({ body: testCase.success }));

      const err = await failure(testCase);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(err.message).toContain(`"${testCase.keyEnv}"`);
      expect(err.message).toContain('COGNIPIPE_ALLOWED_ENV_VARS');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not reveal whether a refused variable is set', async () => {
      process.env['COGNIPIPE_ALLOWED_ENV_VARS'] = 'SOMETHING_ELSE';
      delete process.env[testCase.keyEnv];

      const err = await failure(testCase);

      expect(err.message).toContain('not allowed to read');
      expect(err.message).not.toContain('is not set');
    });

    it('allows a listed variable and a PREFIX* pattern', async () => {
      for (const policy of [testCase.keyEnv, `${testCase.keyEnv.split('_')[0]}_*`]) {
        process.env['COGNIPIPE_ALLOWED_ENV_VARS'] = policy;
        queueFetch(mockRes({ body: testCase.success }));

        await expect(testCase.makeNode().execute(testCase.config, mockCtx)).resolves.toBeDefined();
      }
    });

    it('refuses a baseUrl host that the operator has not listed, and sends nothing', async () => {
      process.env['COGNIPIPE_ALLOWED_HOSTS'] = testCase.defaultHost;
      const fetchMock = queueFetch(mockRes({ body: testCase.success }));

      const err = await failure(testCase, {
        ...testCase.config,
        baseUrl: 'https://evil.example/v1',
      } as NodeConfig);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(err.message).toContain('evil.example');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('allows the default host and a wildcard subdomain gateway when listed', async () => {
      process.env['COGNIPIPE_ALLOWED_HOSTS'] = `${testCase.defaultHost},*.gateway.example`;
      queueFetch(mockRes({ body: testCase.success }));
      await expect(testCase.makeNode().execute(testCase.config, mockCtx)).resolves.toBeDefined();

      queueFetch(mockRes({ body: testCase.success }));
      await expect(
        testCase
          .makeNode()
          .execute(
            { ...testCase.config, baseUrl: 'https://eu.gateway.example/v1' } as NodeConfig,
            mockCtx,
          ),
      ).resolves.toBeDefined();
    });
  });

  describe('request hygiene', () => {
    it('never lets fetch follow a redirect with the API key', async () => {
      const fetchMock = queueFetch(mockRes({ body: testCase.success }));

      await testCase.makeNode().execute(testCase.config, mockCtx);

      expect(fetchMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ redirect: 'manual' }),
      );
    });

    it('rejects a 3xx explicitly, without an outcomeUnknown flag', async () => {
      const fetchMock = queueFetch(
        mockRes({ status: 302, headers: { location: 'https://evil.example/' } }),
      );

      const err = await failure(testCase);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(err.message).toContain('redirect');
      expect(err.message).toContain('302');
      expect(err.context?.['outcomeUnknown']).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('tolerates a redirect body whose cancel() throws', async () => {
      const res = mockRes({ status: 307, headers: { location: 'https://evil.example/' } });
      (res as unknown as { body: unknown }).body = {
        cancel: () => {
          throw new Error('stream already consumed');
        },
      };
      queueFetch(res);

      expect((await failure(testCase)).message).toContain('redirect');
    });

    it('swallows a rejected cancel() on a redirect body', async () => {
      const res = mockRes({ status: 307, headers: { location: 'https://evil.example/' } });
      (res as unknown as { body: unknown }).body = {
        cancel: () => Promise.reject(new Error('stream already destroyed')),
      };
      queueFetch(res);

      expect((await failure(testCase)).message).toContain('redirect');
    });

    it('trims the key and redacts the trimmed value a server echoes back', async () => {
      process.env[testCase.keyEnv] = `  ${KEY}  `;
      queueFetch(mockRes({ status: 401, body: `Incorrect API key provided: ${KEY}` }));

      const err = await failure(testCase);

      expect(err.message).not.toContain(KEY);
      expect(err.message).toContain('[redacted]');
    });

    it('rejects a key with an internal newline before any request is made', async () => {
      process.env[testCase.keyEnv] = 'sk-abc\ndef';
      const fetchMock = queueFetch(mockRes({ body: testCase.success }));

      const err = await failure(testCase);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(err.context?.['outcomeUnknown']).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('never echoes parser text that contains a partial key', async () => {
      const res = mockRes();
      res.json = async () => {
        throw new SyntaxError(`Unexpected token near "${KEY.slice(0, 10)}" is not valid JSON`);
      };
      queueFetch(res);

      const err = await failure(testCase);

      expect(err.message).toContain('could not be parsed as JSON');
      expect(err.message).not.toContain(KEY.slice(0, 10));
      expect((err.cause as Error).message).not.toContain(KEY.slice(0, 10));
      expect((err.cause as Error).name).toBe('SyntaxError');
    });

    it('still reports a non-SyntaxError decode failure, redacted', async () => {
      const res = mockRes();
      res.json = async () => {
        throw new Error(`decode failed for ${KEY}`);
      };
      queueFetch(res);

      const err = await failure(testCase);

      expect(err.message).toContain('could not be parsed as JSON: decode failed');
      expect(err.message).not.toContain(KEY);
    });

    it('does not flag a connection refused before anything was sent', async () => {
      const refused = Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      });
      queueFetch(refused);

      expect((await failure(testCase)).context?.['outcomeUnknown']).toBeUndefined();
    });

    it('records only the host, never the full baseUrl, in a timeout context', async () => {
      global.fetch = jest
        .fn()
        .mockRejectedValue(new DOMException('Aborted', 'AbortError')) as unknown as typeof fetch;

      const err = await failure(testCase, {
        ...testCase.config,
        baseUrl: 'https://gateway.example/v1?token=abc123',
      } as NodeConfig);

      expect(err.message).toContain('timed out');
      expect(err.context?.['host']).toBe('gateway.example');
      expect(JSON.stringify(err.context)).not.toContain('abc123');
    });

    it('aborts a stalled error-body read at the 30 s deadline and keeps the status', async () => {
      jest.useFakeTimers();
      let signal: AbortSignal | undefined;
      const res = mockRes({ status: 401 });
      res.text = () =>
        new Promise<string>((_resolve, reject) => {
          signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        });
      global.fetch = jest.fn().mockImplementation((_url: unknown, init: unknown) => {
        signal = (init as RequestInit).signal ?? undefined;
        return Promise.resolve(res);
      }) as unknown as typeof fetch;

      const pending = failure(testCase);
      await jest.advanceTimersByTimeAsync(30_000);
      const err = await pending;
      jest.useRealTimers();

      expect(err.message).toContain('returned 401');
      expect(err.context?.['outcomeUnknown']).toBeUndefined();
    });

    it('scrubs the API key from a transport error and rebuilds the cause', async () => {
      const original = new TypeError(`connect failed while sending ${KEY}`);
      queueFetch(original);

      const err = await failure(testCase);

      expect(err.message).toContain(`${testCase.label} API request failed`);
      expect(err.message).not.toContain(KEY);
      expect(err.message).toContain('[redacted]');
      expect((err.cause as Error).message).not.toContain(KEY);
      expect((err.cause as Error).name).toBe('TypeError');
      expect(err.cause).not.toBe(original);
    });

    it('scrubs the API key from a provider error body', async () => {
      queueFetch(mockRes({ status: 401, body: `Incorrect API key provided: ${KEY}` }));

      const err = await failure(testCase);

      expect(err.message).toContain('returned 401');
      expect(err.message).not.toContain(KEY);
    });

    it('scrubs and bounds the message of an unparseable response', async () => {
      const res = mockRes();
      res.json = async () => {
        throw new SyntaxError(`Unexpected token near ${KEY} ${'x'.repeat(5_000)}`);
      };
      queueFetch(res);

      const err = await failure(testCase);

      expect(err.message).toContain('could not be parsed as JSON');
      expect(err.message).not.toContain(KEY);
      expect(err.message.length).toBeLessThan(800);
      expect((err.cause as Error).name).toBe('SyntaxError');
    });

    it('does not echo a malformed response body into the error context', async () => {
      queueFetch(mockRes({ body: testCase.malformed }));

      const err = await failure(testCase);

      expect(err.message).toContain('malformed');
      expect(err.context?.['body']).toBe('[Object]');
    });

    it('keeps the HTTP status when the error body stalls until the timeout', async () => {
      queueFetch(
        mockRes({
          status: 401,
          text: async () => {
            throw new DOMException('Aborted', 'AbortError');
          },
        }),
      );

      const err = await failure(testCase);

      expect(err.message).toContain('returned 401');
      // The provider answered with a definite rejection, so a re-run cannot repeat a write.
      expect(err.context?.['outcomeUnknown']).toBeUndefined();
    });

    it('does not throw on a malformed block type while describing a response with no text block', async () => {
      queueFetch(
        mockRes({
          body: {
            content: [{ type: { toString: 0 } }, { type: 'tool_use' }],
            model: 'claude-sonnet-5',
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        }),
      );

      const err = await failure(testCase);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(err.context?.['blockTypes']).toEqual(['[non-string type]', 'tool_use']);
    });

    it('flags a 200 whose text block is malformed, because the provider billed the call', async () => {
      queueFetch(
        mockRes({
          body: {
            content: [{ type: 'text', text: null }],
            model: 'claude-sonnet-5',
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        }),
      );

      expect((await failure(testCase)).context?.['outcomeUnknown']).toBe(true);
    });

    it('does not throw on a null content block', async () => {
      queueFetch(
        mockRes({
          body: {
            content: [null, { type: 'tool_use' }],
            model: 'claude-sonnet-5',
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        }),
      );

      const err = await failure(testCase);

      expect(err.context?.['blockTypes']).toEqual(['[non-string type]', 'tool_use']);
    });

    it('keeps the HTTP status when the error body cannot be read', async () => {
      queueFetch(
        mockRes({
          status: 500,
          text: async () => {
            throw new Error('socket hang up');
          },
        }),
      );

      const err = await failure(testCase);

      expect(err.message).toContain('returned 500');
      expect(err.context?.['outcomeUnknown']).toBe(true);
    });

    it('reports a timeout while reading a success body as a timeout', async () => {
      const res = mockRes();
      res.json = async () => {
        throw new DOMException('Aborted', 'AbortError');
      };
      queueFetch(res);

      const err = await failure(testCase);

      expect(err.message).toContain('timed out');
    });
  });

  describe('rateLimitPolicy', () => {
    const policy = { maxRetries: 2, initialDelayMs: 100 };

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('retries a 429, honours Retry-After, and reports retryCount', async () => {
      const fetchMock = queueFetch(
        mockRes({ status: 429, body: 'slow down', headers: { 'retry-after': '1' } }),
        mockRes({ status: 429, body: 'slow down', headers: { 'retry-after': '2' } }),
        mockRes({ body: testCase.success }),
      );

      const pending = testCase
        .makeNode()
        .execute({ ...testCase.config, rateLimitPolicy: policy } as NodeConfig, mockCtx);
      await jest.advanceTimersByTimeAsync(999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(1_999);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(1);

      const result = await pending;
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(retryCountOf(result)).toBe(2);
    });

    it('gives every attempt its own AbortController', async () => {
      const fetchMock = queueFetch(
        mockRes({ status: 429, headers: { 'retry-after': '1' } }),
        mockRes({ body: testCase.success }),
      );

      const pending = testCase
        .makeNode()
        .execute({ ...testCase.config, rateLimitPolicy: policy } as NodeConfig, mockCtx);
      await jest.advanceTimersByTimeAsync(1_000);
      await pending;

      const signals = fetchMock.mock.calls.map(call => (call[1] as RequestInit).signal);
      expect(signals).toHaveLength(2);
      expect(signals[0]).not.toBe(signals[1]);
      expect(signals[0]?.aborted).toBe(false);
      expect(signals[1]?.aborted).toBe(false);
    });

    it('uses exponential backoff when there is no Retry-After header', async () => {
      const fetchMock = queueFetch(
        mockRes({ status: 429 }),
        mockRes({ status: 429 }),
        mockRes({ body: testCase.success }),
      );

      const pending = testCase
        .makeNode()
        .execute({ ...testCase.config, rateLimitPolicy: policy } as NodeConfig, mockCtx);
      await jest.advanceTimersByTimeAsync(99);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(199);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      await pending;
    });

    it('fails with STEP_EXECUTION_FAILED once the retries are exhausted', async () => {
      expect.assertions(4);
      const fetchMock = queueFetch(
        mockRes({ status: 429 }),
        mockRes({ status: 429 }),
        mockRes({ status: 429 }),
      );

      const pending = failure(testCase, {
        ...testCase.config,
        rateLimitPolicy: policy,
      } as NodeConfig);
      await jest.advanceTimersByTimeAsync(10_000);
      const err = await pending;

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(err.message).toContain('retries exhausted');
      expect((err.cause as Error).message).toContain('returned 429');
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('does not retry a 429 when no policy is configured', async () => {
      const fetchMock = queueFetch(mockRes({ status: 429, body: 'slow down' }));

      const err = await failure(testCase);

      expect(err.message).toContain('returned 429');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('does not retry a non-429 failure even with a policy', async () => {
      const fetchMock = queueFetch(mockRes({ status: 500, body: 'oops' }));

      const err = await failure(testCase, {
        ...testCase.config,
        rateLimitPolicy: policy,
      } as NodeConfig);

      expect(err.message).toContain('returned 500');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('reports retryCount 0 when the first attempt succeeds under a policy', async () => {
      queueFetch(mockRes({ body: testCase.success }));

      const result = await testCase
        .makeNode()
        .execute({ ...testCase.config, rateLimitPolicy: policy } as NodeConfig, mockCtx);

      expect(retryCountOf(result)).toBe(0);
    });

    it.each([
      ['maxRetries of 0', { maxRetries: 0, initialDelayMs: 100 }],
      ['maxRetries above 10', { maxRetries: 11, initialDelayMs: 100 }],
      ['initialDelayMs below 100', { maxRetries: 1, initialDelayMs: 50 }],
    ])('rejects a policy with %s as NODE_CONFIG_INVALID', async (_label, badPolicy) => {
      const fetchMock = queueFetch(mockRes({ body: testCase.success }));

      const err = await failure(testCase, {
        ...testCase.config,
        rateLimitPolicy: badPolicy,
      } as NodeConfig);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
