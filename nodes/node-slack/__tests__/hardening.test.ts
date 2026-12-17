/**
 * @module hardening.test
 *
 * Credential allow-list, no-redirect, scrubbed network errors, the outcomeUnknown flag and the
 * opt-in 429 retry, for both Slack actions. Kept apart from SlackMessageNode.test.ts, which stays
 * untouched as the backward-compatibility baseline. Every Slack call is mocked through
 * `global.fetch`.
 */

import { SlackMessageNode } from '../src/index';
import {
  CogniPipeError,
  isCogniPipeError,
  isOutcomeUnknown,
  COGNIPIPE_ERROR_CODES,
} from '@cognipipe/core';
import type { IExecutionContext, NodeConfig } from '@cognipipe/types';

const ORIGINAL_ENV = process.env;
const ORIGINAL_FETCH = global.fetch;
const mockCtx = {} as IExecutionContext;
const TOKEN = 'xoxb-test-token-123';

const slackSuccessBody = { ok: true, channel: 'C0123ABCD', ts: '1712345678.000100' };

const actions: Array<[string, NodeConfig]> = [
  ['postMessage', { channel: '#general', text: 'Hello' } as NodeConfig],
  [
    'postToThread',
    {
      action: 'postToThread',
      channel: 'C0123ABCD',
      threadTs: '1712345678.000100',
      text: 'Reply',
    } as NodeConfig,
  ],
];

/** A fresh Response each call: a body can only be read once. */
function res(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status: init.status ?? 200,
    headers: init.headers ?? {},
  });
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

async function failure(config: NodeConfig): Promise<CogniPipeError> {
  try {
    await new SlackMessageNode().execute(config, mockCtx);
  } catch (err) {
    if (isCogniPipeError(err)) {
      return err;
    }
    throw err;
  }
  throw new Error('Expected execute() to throw');
}

describe.each(actions)('SlackMessageNode %s hardening', (_action, baseConfig) => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, SLACK_BOT_TOKEN: TOKEN };
    delete process.env['COGNIPIPE_ALLOWED_ENV_VARS'];
    delete process.env['COGNIPIPE_ALLOWED_HOSTS'];
    jest.resetAllMocks();
    global.fetch = jest.fn();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
    global.fetch = ORIGINAL_FETCH;
  });

  describe('credential allow-list', () => {
    it('refuses a tokenEnv that the operator has not listed, and sends nothing', async () => {
      process.env['COGNIPIPE_ALLOWED_ENV_VARS'] = 'SOMETHING_ELSE';
      const fetchMock = queueFetch(res(slackSuccessBody));

      const err = await failure(baseConfig);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(err.message).toContain('"SLACK_BOT_TOKEN"');
      expect(err.message).toContain('COGNIPIPE_ALLOWED_ENV_VARS');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not reveal whether a refused variable is set', async () => {
      process.env['COGNIPIPE_ALLOWED_ENV_VARS'] = 'SOMETHING_ELSE';
      delete process.env['SLACK_BOT_TOKEN'];

      const err = await failure(baseConfig);

      expect(err.message).toContain('not allowed to read');
      expect(err.message).not.toContain('is not set');
    });

    it('allows a listed variable and a PREFIX* pattern', async () => {
      for (const policy of ['SLACK_BOT_TOKEN', 'SLACK_*']) {
        process.env['COGNIPIPE_ALLOWED_ENV_VARS'] = policy;
        queueFetch(res(slackSuccessBody));

        await expect(new SlackMessageNode().execute(baseConfig, mockCtx)).resolves.toMatchObject({
          ok: true,
        });
      }
    });

    it('refuses a baseUrl host that the operator has not listed, and sends nothing', async () => {
      process.env['COGNIPIPE_ALLOWED_HOSTS'] = 'slack.com';
      const fetchMock = queueFetch(res(slackSuccessBody));

      const err = await failure({
        ...baseConfig,
        baseUrl: 'https://evil.example/api',
      } as NodeConfig);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(err.message).toContain('evil.example');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('allows the default host when listed', async () => {
      process.env['COGNIPIPE_ALLOWED_HOSTS'] = 'slack.com';
      queueFetch(res(slackSuccessBody));

      await expect(new SlackMessageNode().execute(baseConfig, mockCtx)).resolves.toMatchObject({
        ok: true,
      });
    });
  });

  describe('request hygiene', () => {
    it('never lets fetch follow a redirect with the bot token', async () => {
      const fetchMock = queueFetch(res(slackSuccessBody));

      await new SlackMessageNode().execute(baseConfig, mockCtx);

      expect(fetchMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ redirect: 'manual' }),
      );
    });

    it('rejects a 3xx explicitly, without an outcomeUnknown flag', async () => {
      const fetchMock = queueFetch(
        res('', { status: 302, headers: { location: 'https://evil.example/' } }),
      );

      const err = await failure(baseConfig);

      expect(err.message).toContain('redirect');
      expect(isOutcomeUnknown(err)).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('tolerates a redirect body whose cancel() throws or rejects', async () => {
      for (const cancel of [
        () => {
          throw new Error('consumed');
        },
        () => Promise.reject(new Error('destroyed')),
      ]) {
        const redirect = res('', { status: 307, headers: { location: 'https://evil.example/' } });
        Object.defineProperty(redirect, 'body', { value: { cancel } });
        queueFetch(redirect);

        expect((await failure(baseConfig)).message).toContain('redirect');
      }
    });

    it('trims the token and redacts the trimmed value a server echoes back', async () => {
      process.env['SLACK_BOT_TOKEN'] = `  ${TOKEN}\n`;
      queueFetch(res(`bad token ${TOKEN}`, { status: 401 }));

      const err = await failure(baseConfig);

      expect(err.message).not.toContain(TOKEN);
    });

    it('rejects a token with an internal space before any request is made', async () => {
      process.env['SLACK_BOT_TOKEN'] = 'xoxb abc';
      const fetchMock = queueFetch(res(slackSuccessBody));

      const err = await failure(baseConfig);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(isOutcomeUnknown(err)).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('scrubs and bounds the token out of a transport error message', async () => {
      queueFetch(new TypeError(`connect failed for ${TOKEN} ${'x'.repeat(5_000)}`));

      const err = await failure(baseConfig);

      expect(err.message).toContain('Slack API request failed');
      expect(err.message).not.toContain(TOKEN);
      expect(err.message).toContain('[REDACTED]');
      expect(err.message.length).toBeLessThan(800);
    });
  });

  describe('outcomeUnknown', () => {
    it('flags a transport failure', async () => {
      queueFetch(new TypeError('fetch failed'));

      expect(isOutcomeUnknown(await failure(baseConfig))).toBe(true);
    });

    it('does not flag a connection refused before anything was sent', async () => {
      queueFetch(
        Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        }),
      );

      expect(isOutcomeUnknown(await failure(baseConfig))).toBe(false);
    });

    it('flags a timeout', async () => {
      // DOMException is not `instanceof Error` inside Jest's sandbox, so queueFetch() cannot carry it.
      global.fetch = jest
        .fn()
        .mockRejectedValue(new DOMException('Aborted', 'AbortError')) as unknown as typeof fetch;

      const err = await failure(baseConfig);

      expect(err.message).toContain('timed out');
      expect(isOutcomeUnknown(err)).toBe(true);
    });

    it('flags a failure while reading the response body', async () => {
      const broken = res(slackSuccessBody);
      jest.spyOn(broken, 'text').mockRejectedValue(new TypeError('terminated'));
      queueFetch(broken);

      expect(isOutcomeUnknown(await failure(baseConfig))).toBe(true);
    });

    it.each([500, 502, 503])('flags an HTTP %i', async status => {
      queueFetch(res('upstream error', { status }));

      const err = await failure(baseConfig);

      expect(err.context).toMatchObject({ status, outcomeUnknown: true });
    });

    it('flags a 200 whose body is not JSON', async () => {
      queueFetch(res('<html>gateway</html>'));

      expect(isOutcomeUnknown(await failure(baseConfig))).toBe(true);
    });

    it('flags a 200 whose body is not a JSON object', async () => {
      queueFetch(res([1, 2, 3]));

      expect(isOutcomeUnknown(await failure(baseConfig))).toBe(true);
    });

    it.each([[{}], [{ ok: 'yes', channel: 'C1', ts: '1.1' }]])(
      'flags a 200 whose "ok" is missing or not a boolean (%j)',
      async body => {
        queueFetch(res(body));

        expect(isOutcomeUnknown(await failure(baseConfig))).toBe(true);
      },
    );

    it('flags ok: true without the ids, because the message was in fact posted', async () => {
      queueFetch(res({ ok: true }));

      expect(isOutcomeUnknown(await failure(baseConfig))).toBe(true);
    });

    it.each([
      ['an HTTP 400', () => res('bad request', { status: 400 })],
      ['an HTTP 401', () => res('unauthorized', { status: 401 })],
      ['an HTTP 429', () => res('slow down', { status: 429, headers: { 'Retry-After': '5' } })],
      ['a Slack ok: false', () => res({ ok: false, error: 'channel_not_found' })],
    ])('does not flag %s, which is a definite failure', async (_label, makeResponse) => {
      queueFetch(makeResponse());

      const err = await failure(baseConfig);

      expect(isOutcomeUnknown(err)).toBe(false);
      expect(Object.hasOwn(err.context ?? {}, 'outcomeUnknown')).toBe(false);
    });

    it('does not flag a config error, which is raised before anything is sent', async () => {
      const err = await failure({ ...baseConfig, channel: '' } as NodeConfig);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(isOutcomeUnknown(err)).toBe(false);
    });
  });

  describe('rateLimitPolicy', () => {
    const policy = { maxRetries: 2, initialDelayMs: 100 };
    const withPolicy = { ...baseConfig, rateLimitPolicy: policy } as NodeConfig;

    beforeEach(() => jest.useFakeTimers());

    it('retries a 429, honours Retry-After, then succeeds', async () => {
      const fetchMock = queueFetch(
        res('slow down', { status: 429, headers: { 'Retry-After': '1' } }),
        res('slow down', { status: 429, headers: { 'Retry-After': '2' } }),
        res(slackSuccessBody),
      );

      const pending = new SlackMessageNode().execute(withPolicy, mockCtx);
      await jest.advanceTimersByTimeAsync(999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(2_000);

      await expect(pending).resolves.toMatchObject({ ok: true, ts: '1712345678.000100' });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('gives every attempt its own AbortController', async () => {
      const fetchMock = queueFetch(
        res('slow down', { status: 429, headers: { 'Retry-After': '1' } }),
        res(slackSuccessBody),
      );

      const pending = new SlackMessageNode().execute(withPolicy, mockCtx);
      await jest.advanceTimersByTimeAsync(1_000);
      await pending;

      const signals = fetchMock.mock.calls.map(call => (call[1] as RequestInit).signal);
      expect(signals).toHaveLength(2);
      expect(signals[0]).not.toBe(signals[1]);
      expect(signals[1]?.aborted).toBe(false);
    });

    it('falls back to exponential backoff when Retry-After is absent or malformed', async () => {
      const fetchMock = queueFetch(
        res('slow down', { status: 429 }),
        res('slow down', { status: 429, headers: { 'Retry-After': 'soon' } }),
        res(slackSuccessBody),
      );

      const pending = new SlackMessageNode().execute(withPolicy, mockCtx);
      await jest.advanceTimersByTimeAsync(100);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(200);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      await pending;
    });

    it('fails with STEP_EXECUTION_FAILED once the retries are exhausted', async () => {
      expect.assertions(4);
      const fetchMock = queueFetch(
        res('x', { status: 429 }),
        res('x', { status: 429 }),
        res('x', { status: 429 }),
      );

      const pending = failure(withPolicy);
      await jest.advanceTimersByTimeAsync(10_000);
      const err = await pending;

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(err.message).toContain('retries exhausted');
      expect((err.cause as Error).message).toContain('rate limit exceeded');
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('does not retry a 429 without a policy, and names both ways to opt in', async () => {
      const fetchMock = queueFetch(
        res('slow down', { status: 429, headers: { 'Retry-After': '5' } }),
      );

      const err = await failure(baseConfig);

      expect(err.message).toContain('retry after 5 seconds');
      expect(err.message).toContain('"retry:"');
      expect(err.message).toContain('"rateLimitPolicy"');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('does not retry an HTTP 500 even with a policy', async () => {
      const fetchMock = queueFetch(res('oops', { status: 500 }));

      const err = await failure(withPolicy);

      expect(err.message).toContain('returned 500');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['maxRetries of 0', { maxRetries: 0, initialDelayMs: 100 }],
      ['maxRetries above 10', { maxRetries: 11, initialDelayMs: 100 }],
      ['initialDelayMs below 100', { maxRetries: 1, initialDelayMs: 50 }],
    ])('rejects a policy with %s as NODE_CONFIG_INVALID', async (_label, badPolicy) => {
      const fetchMock = queueFetch(res(slackSuccessBody));

      const err = await failure({ ...baseConfig, rateLimitPolicy: badPolicy } as NodeConfig);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
