import { HttpNode } from '../src/index';
import type { IExecutionContext } from '@cognipipe/types';
import {
  CogniPipeError,
  COGNIPIPE_ERROR_CODES,
  OUTCOME_UNKNOWN_CONTEXT_KEY,
  isCogniPipeError,
  isOutcomeUnknown,
} from '@cognipipe/core';
import { ALLOWED_HOSTS_ENV } from '@cognipipe/sdk';

const mockFetch = jest.fn();
const mockContext = {} as unknown as IExecutionContext;

const savedAllowedHosts = process.env[ALLOWED_HOSTS_ENV];

beforeAll(() => {
  Object.defineProperty(globalThis, 'fetch', { writable: true, value: mockFetch });
});

afterAll(() => {
  Object.defineProperty(globalThis, 'fetch', { writable: true, value: undefined });
});

beforeEach(() => {
  mockFetch.mockReset();
  delete process.env[ALLOWED_HOSTS_ENV];
});

afterEach(() => {
  if (savedAllowedHosts === undefined) {
    delete process.env[ALLOWED_HOSTS_ENV];
  } else {
    process.env[ALLOWED_HOSTS_ENV] = savedAllowedHosts;
  }
});

function jsonResponse(): Response {
  return {
    status: 200,
    statusText: 'OK',
    ok: true,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: jest.fn(async () => ({ done: true })),
    text: jest.fn(async () => '{"done":true}'),
  } as unknown as Response;
}

function redirectResponse(status: number, location: string): Response {
  return {
    status,
    statusText: 'Redirect',
    ok: false,
    headers: new Headers({ location }),
    body: { cancel: jest.fn(() => Promise.resolve()) },
    json: jest.fn(),
    text: jest.fn(async () => ''),
  } as unknown as Response;
}

/** A response whose body claims to be JSON but cannot be parsed. */
function brokenJsonResponse(status = 200): Response {
  return {
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: jest.fn(async () => {
      throw new SyntaxError('Unexpected end of JSON input');
    }),
    text: jest.fn(),
  } as unknown as Response;
}

/** Runs fn and returns what it threw, asserting it is a CogniPipeError. */
async function thrownError(fn: () => Promise<unknown>): Promise<CogniPipeError> {
  let thrown: unknown;
  try {
    await fn();
  } catch (err) {
    thrown = err;
  }
  expect(isCogniPipeError(thrown)).toBe(true);
  return thrown as CogniPipeError;
}

describe('HttpNode host allow-list (COGNIPIPE_ALLOWED_HOSTS)', () => {
  it('sends the request when the variable is unset', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse());

    const output = await new HttpNode().execute(
      { url: 'https://anywhere.example.org/x' },
      mockContext,
    );

    expect(output.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('refuses a url whose host is not listed, before anything is sent', async () => {
    process.env[ALLOWED_HOSTS_ENV] = 'api.example.com';

    const err = await thrownError(() =>
      new HttpNode().execute({ url: 'https://evil.example.org/steal' }, mockContext),
    );

    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
    expect(err.message).toContain('evil.example.org');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('sends the request when the host is listed', async () => {
    process.env[ALLOWED_HOSTS_ENV] = 'api.example.com';
    mockFetch.mockResolvedValueOnce(jsonResponse());

    const output = await new HttpNode().execute({ url: 'https://api.example.com/x' }, mockContext);

    expect(output.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('refuses a redirect to a host outside the list and sends nothing further', async () => {
    process.env[ALLOWED_HOSTS_ENV] = 'api.example.com';
    mockFetch.mockResolvedValueOnce(redirectResponse(302, 'https://evil.example.org/next'));

    const err = await thrownError(() =>
      new HttpNode().execute(
        {
          url: 'https://api.example.com/start',
          headers: { Authorization: 'Bearer secret-token-value' },
        },
        mockContext,
      ),
    );

    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
    expect(err.message).toContain('redirected to a host that is not allowed');
    expect(err.message).toContain('evil.example.org');
    expect(err.message).not.toContain('secret-token-value');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('follows a redirect to another listed host', async () => {
    process.env[ALLOWED_HOSTS_ENV] = 'api.example.com, cdn.example.com';
    mockFetch
      .mockResolvedValueOnce(redirectResponse(302, 'https://cdn.example.com/file'))
      .mockResolvedValueOnce(jsonResponse());

    const output = await new HttpNode().execute(
      { url: 'https://api.example.com/start' },
      mockContext,
    );

    expect(output.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1]?.[0]).toBe('https://cdn.example.com/file');
  });
});

describe('HttpNode outcome-unknown flag', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
    'flags a %s whose request failed with a network error',
    async method => {
      mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'));

      const err = await thrownError(() =>
        new HttpNode().execute({ url: 'https://api.example.com/items', method }, mockContext),
      );

      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(err.context?.[OUTCOME_UNKNOWN_CONTEXT_KEY]).toBe(true);
      expect(isOutcomeUnknown(err)).toBe(true);
    },
  );

  it('flags a POST that timed out', async () => {
    mockFetch.mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'));

    const err = await thrownError(() =>
      new HttpNode().execute({ url: 'https://api.example.com/items', method: 'POST' }, mockContext),
    );

    expect(err.message).toContain('timed out');
    expect(isOutcomeUnknown(err)).toBe(true);
  });

  it('flags a POST whose 200 response body cannot be parsed', async () => {
    mockFetch.mockResolvedValueOnce(brokenJsonResponse());

    const err = await thrownError(() =>
      new HttpNode().execute({ url: 'https://api.example.com/items', method: 'POST' }, mockContext),
    );

    expect(isOutcomeUnknown(err)).toBe(true);
  });

  it('does not flag a GET, however it failed', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'));
    const networkError = await thrownError(() =>
      new HttpNode().execute({ url: 'https://api.example.com/items' }, mockContext),
    );

    mockFetch.mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'));
    const timeoutError = await thrownError(() =>
      new HttpNode().execute({ url: 'https://api.example.com/items' }, mockContext),
    );

    expect(isOutcomeUnknown(networkError)).toBe(false);
    expect(isOutcomeUnknown(timeoutError)).toBe(false);
    expect(networkError.context).not.toHaveProperty(OUTCOME_UNKNOWN_CONTEXT_KEY);
  });

  it('does not flag a refused redirect: the server answered', async () => {
    mockFetch.mockResolvedValueOnce(redirectResponse(307, 'http://api.example.com/plain'));

    const err = await thrownError(() =>
      new HttpNode().execute({ url: 'https://api.example.com/items', method: 'POST' }, mockContext),
    );

    expect(err.message).toContain('https to http');
    expect(isOutcomeUnknown(err)).toBe(false);
  });

  it('flags a POST that follows a 307 and then fails on the replayed request', async () => {
    mockFetch
      .mockResolvedValueOnce(redirectResponse(307, '/v2/items'))
      .mockRejectedValueOnce(new TypeError('fetch failed'));

    const err = await thrownError(() =>
      new HttpNode().execute(
        { url: 'https://api.example.com/items', method: 'POST', body: '{"a":1}' },
        mockContext,
      ),
    );

    expect(isOutcomeUnknown(err)).toBe(true);
  });

  it('does not flag a POST turned into a GET by a 303 when the GET fails', async () => {
    mockFetch
      .mockResolvedValueOnce(redirectResponse(303, '/result'))
      .mockRejectedValueOnce(new TypeError('fetch failed'));

    const err = await thrownError(() =>
      new HttpNode().execute({ url: 'https://api.example.com/items', method: 'POST' }, mockContext),
    );

    expect(isOutcomeUnknown(err)).toBe(false);
  });
});

describe('HttpNode answered rejections and echoed redirect schemes', () => {
  it.each([400, 429])(
    'does not flag a POST the server rejected with a %i whose JSON body cannot be parsed',
    async status => {
      mockFetch.mockResolvedValueOnce(brokenJsonResponse(status));

      const err = await thrownError(() =>
        new HttpNode().execute(
          { url: 'https://api.example.com/items', method: 'POST' },
          mockContext,
        ),
      );

      expect(isOutcomeUnknown(err)).toBe(false);
    },
  );

  it('still flags a POST answered with a 5xx whose JSON body cannot be parsed', async () => {
    mockFetch.mockResolvedValueOnce(brokenJsonResponse(502));

    const err = await thrownError(() =>
      new HttpNode().execute({ url: 'https://api.example.com/items', method: 'POST' }, mockContext),
    );

    expect(isOutcomeUnknown(err)).toBe(true);
  });

  it('bounds and redacts the scheme of a redirect to an unsupported protocol', async () => {
    mockFetch.mockResolvedValueOnce(
      redirectResponse(302, `supersecrettokenvalue${'a'.repeat(300)}:/x`),
    );

    const err = await thrownError(() =>
      new HttpNode().execute(
        {
          url: 'https://api.example.com/start',
          headers: { Authorization: 'Bearer supersecrettokenvalue' },
        },
        mockContext,
      ),
    );

    expect(err.message).toContain('unsupported protocol');
    expect(err.message).not.toContain('supersecrettokenvalue');
    expect(err.message.length).toBeLessThan(400);
    expect(String(err.context?.['protocol']).length).toBeLessThan(120);
  });
});

describe('HttpNode pre-dispatch validation', () => {
  it('rejects an invalid header on a POST without dispatching or flagging', async () => {
    const err = await thrownError(() =>
      new HttpNode().execute(
        { url: 'https://api.example.com/items', method: 'POST', headers: { 'X-Bad': 'a\nb' } },
        mockContext,
      ),
    );

    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(isOutcomeUnknown(err)).toBe(false);
  });

  it('rejects a credentialed url without echoing it', async () => {
    const err = await thrownError(() =>
      new HttpNode().execute(
        { url: 'https://user:hunter2@api.example.com/x', method: 'POST' },
        mockContext,
      ),
    );

    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
    expect(JSON.stringify([err.message, err.context])).not.toContain('hunter2');
    expect(mockFetch).not.toHaveBeenCalled();
    expect(isOutcomeUnknown(err)).toBe(false);
  });

  it('refuses a credentialed Location without sending a second request', async () => {
    mockFetch.mockResolvedValueOnce(redirectResponse(302, 'https://u:hunter2@api.example.com/x'));

    const err = await thrownError(() =>
      new HttpNode().execute({ url: 'https://api.example.com/start', method: 'POST' }, mockContext),
    );

    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
    expect(err.message).toContain('credentials');
    expect(JSON.stringify([err.message, err.context])).not.toContain('hunter2');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(isOutcomeUnknown(err)).toBe(false);
  });
});

describe('HttpNode echoed URLs', () => {
  it('never shows a query string in an error message or context', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'));

    const err = await thrownError(() =>
      new HttpNode().execute(
        { url: 'https://api.example.com/items?token=abc123#frag', method: 'POST' },
        mockContext,
      ),
    );

    expect(err.message).toContain('https://api.example.com/items?[redacted]');
    expect(JSON.stringify([err.message, err.context])).not.toContain('abc123');
    expect(err.context?.['url']).toBe('https://api.example.com/items?[redacted]');
  });

  it('leaves a query-less URL exactly as configured', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'));

    const err = await thrownError(() =>
      new HttpNode().execute({ url: 'https://api.example.com/items' }, mockContext),
    );

    expect(err.message).toContain('"https://api.example.com/items"');
  });
});
