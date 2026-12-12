/**
 * @module hardening.test
 *
 * Credential allow-list, opt-in 429 retries and the outcomeUnknown flag for GitHubNode. Kept
 * apart from GitHubNode.test.ts, which stays untouched as the backward-compatibility baseline.
 * Every GitHub call is mocked through `global.fetch`.
 */

import { GitHubNode } from '../src/index';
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
const TOKEN = 'ghp_hardening_token_123';

const listConfig = { action: 'list-issues', repo: 'acme/widgets' } as NodeConfig;
const commentConfig = {
  action: 'create-comment',
  repo: 'acme/widgets',
  issueNumber: 7,
  body: 'LGTM!',
} as NodeConfig;
const issueConfig = {
  action: 'create-issue',
  repo: 'acme/widgets',
  title: 'Something broke',
} as NodeConfig;
const closeConfig = { action: 'close-issue', repo: 'acme/widgets', issueNumber: 7 } as NodeConfig;
const prConfig = { action: 'get-pr', repo: 'acme/widgets', number: 42 } as NodeConfig;

const rawComment = {
  id: 123456,
  html_url: 'https://github.com/acme/widgets/issues/7#issuecomment-123456',
  created_at: '2026-03-03T00:00:00Z',
};
const rawCreatedIssue = {
  number: 9,
  html_url: 'https://github.com/acme/widgets/issues/9',
  state: 'open',
};

interface ResInit {
  status?: number;
  headers?: Record<string, string>;
  text?: () => Promise<string>;
}

/** A fresh response object per call; `ok` follows the status. */
function res(body: unknown, init: ResInit = {}): Response {
  const { status = 200, headers = {}, text } = init;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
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

async function failure(config: NodeConfig): Promise<CogniPipeError> {
  try {
    await new GitHubNode().execute(config, mockCtx);
  } catch (err) {
    if (isCogniPipeError(err)) {
      return err;
    }
    throw err;
  }
  throw new Error('Expected execute() to throw');
}

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV, GITHUB_TOKEN: TOKEN };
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

describe('GitHubNode credential allow-list', () => {
  it('refuses a tokenEnv that the operator has not listed, and sends nothing', async () => {
    process.env['COGNIPIPE_ALLOWED_ENV_VARS'] = 'SOMETHING_ELSE';
    const fetchMock = queueFetch(res([]));

    const err = await failure(listConfig);

    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
    expect(err.message).toContain('"GITHUB_TOKEN"');
    expect(err.message).toContain('COGNIPIPE_ALLOWED_ENV_VARS');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not reveal whether a refused variable is set', async () => {
    process.env['COGNIPIPE_ALLOWED_ENV_VARS'] = 'SOMETHING_ELSE';
    delete process.env['GITHUB_TOKEN'];

    const err = await failure(listConfig);

    expect(err.message).toContain('not allowed to read');
    expect(err.message).not.toContain('is not set');
  });

  it('allows a listed variable and a PREFIX* pattern', async () => {
    for (const policy of ['GITHUB_TOKEN', 'GITHUB_*']) {
      process.env['COGNIPIPE_ALLOWED_ENV_VARS'] = policy;
      queueFetch(res([]));

      await expect(new GitHubNode().execute(listConfig, mockCtx)).resolves.toMatchObject({
        count: 0,
      });
    }
  });

  it('refuses a baseUrl host that the operator has not listed, and sends nothing', async () => {
    process.env['COGNIPIPE_ALLOWED_HOSTS'] = 'api.github.com';
    const fetchMock = queueFetch(res([]));

    const err = await failure({
      ...listConfig,
      baseUrl: 'https://evil.example/api/v3',
    } as NodeConfig);

    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
    expect(err.message).toContain('evil.example');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows the default host and a wildcard GitHub Enterprise host when listed', async () => {
    process.env['COGNIPIPE_ALLOWED_HOSTS'] = 'api.github.com,*.ghe.example';
    queueFetch(res([]));
    await expect(new GitHubNode().execute(listConfig, mockCtx)).resolves.toBeDefined();

    queueFetch(res([]));
    await expect(
      new GitHubNode().execute(
        { ...listConfig, baseUrl: 'https://git.ghe.example/api/v3' } as NodeConfig,
        mockCtx,
      ),
    ).resolves.toBeDefined();
  });
});

describe('GitHubNode rateLimitPolicy', () => {
  const policy = { maxRetries: 2, initialDelayMs: 100 };
  const withPolicy = { ...listConfig, rateLimitPolicy: policy } as NodeConfig;

  beforeEach(() => jest.useFakeTimers());

  it('retries a 429, honours Retry-After, then succeeds', async () => {
    const fetchMock = queueFetch(
      res({ message: 'slow down' }, { status: 429, headers: { 'retry-after': '1' } }),
      res({ message: 'slow down' }, { status: 429, headers: { 'retry-after': '2' } }),
      res([]),
    );

    const pending = new GitHubNode().execute(withPolicy, mockCtx);
    await jest.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(2_000);

    await expect(pending).resolves.toMatchObject({ count: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('gives every attempt its own AbortController', async () => {
    const fetchMock = queueFetch(
      res({ message: 'slow down' }, { status: 429, headers: { 'retry-after': '1' } }),
      res([]),
    );

    const pending = new GitHubNode().execute(withPolicy, mockCtx);
    await jest.advanceTimersByTimeAsync(1_000);
    await pending;

    const signals = fetchMock.mock.calls.map(call => (call[1] as RequestInit).signal);
    expect(signals).toHaveLength(2);
    expect(signals[0]).not.toBe(signals[1]);
    expect(signals[1]?.aborted).toBe(false);
  });

  it('retries a 403 that carries a Retry-After header', async () => {
    const fetchMock = queueFetch(
      res({ message: 'wait' }, { status: 403, headers: { 'retry-after': '1' } }),
      res([]),
    );

    const pending = new GitHubNode().execute(withPolicy, mockCtx);
    await jest.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ count: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a secondary-rate-limit 403 without any header, using exponential backoff', async () => {
    const fetchMock = queueFetch(
      res({ message: 'You have exceeded a secondary rate limit.' }, { status: 403 }),
      res([]),
    );

    const pending = new GitHubNode().execute(withPolicy, mockCtx);
    await jest.advanceTimersByTimeAsync(99);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toMatchObject({ count: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry an exhausted primary quota, whose reset is too far away to wait for', async () => {
    const fetchMock = queueFetch(
      res(
        { message: 'API rate limit exceeded' },
        {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1767225600' },
        },
      ),
    );

    const err = await failure(withPolicy);

    expect(err.message).toContain('rate limit exceeded');
    expect(err.message).toContain('resets at');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry an ordinary 403', async () => {
    const fetchMock = queueFetch(res({ message: 'Resource not accessible' }, { status: 403 }));

    const err = await failure(withPolicy);

    expect(err.message).toContain('HTTP 403');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a create-comment POST, re-sending the same body', async () => {
    const fetchMock = queueFetch(
      res({ message: 'slow down' }, { status: 429, headers: { 'retry-after': '1' } }),
      res(rawComment, { status: 201 }),
    );

    const pending = new GitHubNode().execute(
      { ...commentConfig, rateLimitPolicy: policy } as NodeConfig,
      mockCtx,
    );
    await jest.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ action: 'create-comment', id: 123456 });
    const bodies = fetchMock.mock.calls.map(call => (call[1] as RequestInit).body);
    expect(bodies[0]).toBe(JSON.stringify({ body: 'LGTM!' }));
    expect(bodies[1]).toBe(bodies[0]);
  });

  it('fails with STEP_EXECUTION_FAILED once the retries are exhausted', async () => {
    expect.assertions(4);
    const fetchMock = queueFetch(
      res({ message: 'x' }, { status: 429 }),
      res({ message: 'x' }, { status: 429 }),
      res({ message: 'x' }, { status: 429 }),
    );

    const pending = failure(withPolicy);
    await jest.advanceTimersByTimeAsync(10_000);
    const err = await pending;

    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
    expect(err.message).toContain('retries exhausted');
    expect((err.cause as Error).message).toContain('HTTP 429');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry a 429 when no policy is configured', async () => {
    const fetchMock = queueFetch(
      res({ message: 'x' }, { status: 429, headers: { 'retry-after': '1' } }),
    );

    const err = await failure(listConfig);

    expect(err.message).toContain('rate limit exceeded');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a 500 even with a policy', async () => {
    const fetchMock = queueFetch(res({ message: 'oops' }, { status: 500 }));

    const err = await failure(withPolicy);

    expect(err.message).toContain('HTTP 500');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['maxRetries of 0', { maxRetries: 0, initialDelayMs: 100 }],
    ['maxRetries above 10', { maxRetries: 11, initialDelayMs: 100 }],
    ['initialDelayMs below 100', { maxRetries: 1, initialDelayMs: 50 }],
  ])('rejects a policy with %s as NODE_CONFIG_INVALID', async (_label, badPolicy) => {
    const fetchMock = queueFetch(res([]));

    const err = await failure({ ...listConfig, rateLimitPolicy: badPolicy } as NodeConfig);

    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GitHubNode outcomeUnknown', () => {
  const posts: Array<[string, NodeConfig, unknown]> = [
    ['create-comment', commentConfig, rawComment],
    ['create-issue', issueConfig, rawCreatedIssue],
  ];

  describe.each(posts)('%s (POST)', (_action, config, rawSuccess) => {
    it('flags a transport failure', async () => {
      queueFetch(new TypeError('fetch failed'));

      expect(isOutcomeUnknown(await failure(config))).toBe(true);
    });

    it('flags a timeout', async () => {
      // DOMException is not `instanceof Error` inside Jest's sandbox, so queueFetch() cannot carry it.
      global.fetch = jest
        .fn()
        .mockRejectedValue(new DOMException('Aborted', 'AbortError')) as unknown as typeof fetch;

      const err = await failure(config);

      expect(err.message).toContain('timed out');
      expect(isOutcomeUnknown(err)).toBe(true);
    });

    it.each([500, 502, 503])('flags an HTTP %i', async status => {
      queueFetch(res({ message: 'upstream' }, { status }));

      const err = await failure(config);

      expect(err.context).toMatchObject({ status, outcomeUnknown: true });
    });

    it('flags a success body that never finishes arriving', async () => {
      queueFetch(
        res(rawSuccess, {
          status: 201,
          text: async () => {
            throw new TypeError('terminated');
          },
        }),
      );

      expect(isOutcomeUnknown(await failure(config))).toBe(true);
    });

    it('flags a success body that is not JSON', async () => {
      queueFetch(res('<html>gateway</html>', { status: 201 }));

      expect(isOutcomeUnknown(await failure(config))).toBe(true);
    });

    it('flags an unexpected 2xx status', async () => {
      queueFetch(res(rawSuccess, { status: 200 }));

      const err = await failure(config);

      expect(err.message).toContain('where HTTP 201 was expected');
      expect(isOutcomeUnknown(err)).toBe(true);
    });

    it('flags a 201 whose body cannot be mapped, because the thing was in fact created', async () => {
      queueFetch(res({}, { status: 201 }));

      const err = await failure(config);

      expect(err.message).toContain('incomplete response');
      expect(isOutcomeUnknown(err)).toBe(true);
    });

    it.each([
      ['an HTTP 401', 401],
      ['an HTTP 404', 404],
      ['an HTTP 422', 422],
      ['a 429', 429],
    ])('does not flag %s, which is a definite failure', async (_label, status) => {
      queueFetch(res({ message: 'no' }, { status }));

      const err = await failure(config);

      expect(isOutcomeUnknown(err)).toBe(false);
      expect(Object.hasOwn(err.context ?? {}, 'outcomeUnknown')).toBe(false);
    });

    it('does not flag a refused redirect, because a redirect is answered before the request runs', async () => {
      queueFetch(res('', { status: 307, headers: { location: 'https://evil.example/x' } }));

      const err = await failure(config);

      expect(err.message).toContain('redirected');
      expect(isOutcomeUnknown(err)).toBe(false);
    });

    it('does not flag a config error, which is raised before anything is sent', async () => {
      const err = await failure({ ...config, repo: 'not a repo' } as NodeConfig);

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(isOutcomeUnknown(err)).toBe(false);
    });
  });

  it.each([
    ['list-issues', listConfig],
    ['get-pr', prConfig],
  ])(
    'never flags a read-only %s, even after a transport failure or a 5xx',
    async (_action, config) => {
      queueFetch(new TypeError('fetch failed'));
      expect(isOutcomeUnknown(await failure(config))).toBe(false);

      queueFetch(res({ message: 'upstream' }, { status: 502 }));
      expect(isOutcomeUnknown(await failure(config))).toBe(false);
    },
  );

  it('never flags close-issue (PATCH), whose end state is the same however often it runs', async () => {
    queueFetch(new TypeError('fetch failed'));
    expect(isOutcomeUnknown(await failure(closeConfig))).toBe(false);

    queueFetch(res({ message: 'upstream' }, { status: 502 }));
    expect(isOutcomeUnknown(await failure(closeConfig))).toBe(false);
  });
});
