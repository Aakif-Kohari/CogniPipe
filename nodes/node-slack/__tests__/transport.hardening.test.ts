import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { IExecutionContext, NodeConfig } from '@cognipipe/types';
import { SlackMessageNode } from '../src/SlackMessageNode.js';

const TOKEN = 'xoxb-test-token-123';
const ctx = {} as IExecutionContext;
const ORIGINAL_ENV = process.env;
const ORIGINAL_FETCH = global.fetch;

describe('SlackMessageNode transport hardening', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, SLACK_BOT_TOKEN: TOKEN };
    // A developer's own allow-lists must not change what these tests see.
    delete process.env['COGNIPIPE_ALLOWED_ENV_VARS'];
    delete process.env['COGNIPIPE_ALLOWED_HOSTS'];
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    global.fetch = ORIGINAL_FETCH;
  });

  const failure = async (extra: Record<string, unknown> = {}) =>
    new SlackMessageNode().execute({ channel: '#a', text: 'x', ...extra } as NodeConfig, ctx).then(
      () => {
        throw new Error('expected a failure');
      },
      (err: unknown) =>
        err as Error & { context?: Record<string, unknown>; cause?: { message: string } },
    );

  const unreadable = (status: number): Response =>
    ({
      ok: false,
      status,
      headers: new Headers(),
      text: async () => {
        throw new TypeError('terminated');
      },
    }) as unknown as Response;

  it('rejects credentials in baseUrl without echoing them', async () => {
    const err = await failure({ baseUrl: 'https://user:hunter2@gateway.example/api' });

    expect(err.message).toContain('must not contain a username or password');
    expect(err.message).not.toContain('hunter2');
  });

  it('redacts the token from .cause', async () => {
    global.fetch = jest.fn<typeof fetch>().mockRejectedValue(new TypeError(`boom ${TOKEN}`));

    expect((await failure()).cause?.message).toBe('boom [redacted]');
  });

  it('keeps a 401 a 401 when its body cannot be read', async () => {
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue(unreadable(401));

    const err = await failure();

    expect(err.context).toEqual({ status: 401 });
  });

  it('keeps a 401 a 401 when its body stalls until the timeout', async () => {
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue({
      ok: false,
      status: 401,
      headers: new Headers(),
      text: async () => {
        throw new DOMException('Aborted', 'AbortError');
      },
    } as unknown as Response);

    const err = await failure();

    expect(err.message).toContain('returned 401');
    expect(err.context).toEqual({ status: 401 });
  });

  it('retries a 429 whose body cannot be read', async () => {
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue(unreadable(429));

    await failure({ rateLimitPolicy: { maxRetries: 1, initialDelayMs: 100 } });

    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});
