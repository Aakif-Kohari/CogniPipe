import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { IExecutionContext, NodeConfig } from '@cognipipe/types';
import { ChatCompletionNode } from '../src/ChatCompletionNode.js';
import { EmbeddingNode } from '../src/EmbeddingNode.js';

const CASES = [
  {
    name: 'ChatCompletionNode',
    make: () => new ChatCompletionNode(),
    config: { model: 'gpt-4o', prompt: 'x' },
  },
  {
    name: 'EmbeddingNode',
    make: () => new EmbeddingNode(),
    config: { model: 'text-embedding-3-small', input: 'x' },
  },
];
const ctx = {} as IExecutionContext;
const ORIGINAL_ENV = process.env;
const ORIGINAL_FETCH = global.fetch;

describe.each(CASES)('$name request hardening', ({ make, config }) => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, OPENAI_API_KEY: 'test-key-123' };
    // A developer's own allow-lists must not change what these tests see.
    delete process.env['COGNIPIPE_ALLOWED_ENV_VARS'];
    delete process.env['COGNIPIPE_ALLOWED_HOSTS'];
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    global.fetch = ORIGINAL_FETCH;
  });

  const failure = async (extra: Record<string, unknown> = {}) =>
    make()
      .execute({ ...config, ...extra } as NodeConfig, ctx)
      .then(
        () => {
          throw new Error('expected a failure');
        },
        (err: unknown) => err as Error & { context?: Record<string, unknown> },
      );

  it.each(['http', 'https'])(
    'rejects credentials in a %s baseUrl without echoing them',
    async p => {
      global.fetch = jest.fn<typeof fetch>();

      const err = await failure({ baseUrl: `${p}://user:hunter2@gateway.example/v1` });

      expect(err.message).toContain('must not contain a username or password');
      expect(JSON.stringify([err.message, err.context])).not.toContain('hunter2');
      expect(global.fetch).not.toHaveBeenCalled();
    },
  );

  it('flags a dropped connection as outcome unknown', async () => {
    global.fetch = jest.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));

    expect((await failure()).context?.['outcomeUnknown']).toBe(true);
  });

  it('does not flag a request the provider rejected', async () => {
    global.fetch = jest
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('bad request', { status: 400 }));

    expect((await failure()).context?.['outcomeUnknown']).toBeUndefined();
  });

  it('redacts the key from a bare JSON string response', async () => {
    global.fetch = jest
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify('bad key test-key-123'), { status: 200 }));

    expect((await failure()).context?.['body']).toBe('bad key [redacted]');
  });

  it('retries a 429 whose body cannot be read', async () => {
    const unreadable = {
      ok: false,
      status: 429,
      headers: new Headers(),
      text: async () => {
        throw new TypeError('terminated');
      },
    } as unknown as Response;
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue(unreadable);

    await failure({ rateLimitPolicy: { maxRetries: 1, initialDelayMs: 100 } });

    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});
