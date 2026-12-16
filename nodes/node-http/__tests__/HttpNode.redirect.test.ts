import { HttpNode } from '../src/index';
import type { IExecutionContext } from '@cognipipe/types';
import { CogniPipeError, isCogniPipeError, COGNIPIPE_ERROR_CODES } from '@cognipipe/core';

const mockFetch = jest.fn();
const mockContext = {} as unknown as IExecutionContext;

beforeAll(() => {
  Object.defineProperty(globalThis, 'fetch', { writable: true, value: mockFetch });
});

afterAll(() => {
  Object.defineProperty(globalThis, 'fetch', { writable: true, value: undefined });
});

beforeEach(() => {
  mockFetch.mockReset();
});

/** A 3xx response with a readable Location header, as undici returns for redirect:'manual'. */
function redirectResponse(status: number, location?: string): Response {
  return {
    status,
    statusText: 'Found',
    ok: false,
    headers: new Headers(location === undefined ? {} : { location }),
    body: { cancel: jest.fn(() => Promise.resolve()) },
    json: jest.fn(),
    text: jest.fn(async () => ''),
  } as unknown as Response;
}

function okResponse(): Response {
  return {
    status: 200,
    statusText: 'OK',
    ok: true,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: jest.fn(async () => ({ done: true })),
    text: jest.fn(async () => '{"done":true}'),
  } as unknown as Response;
}

/** Runs fn, asserts it fails with STEP_EXECUTION_FAILED (2 assertions) and returns the error. */
async function expectStepFailure(fn: () => Promise<unknown>): Promise<CogniPipeError> {
  let thrown: unknown;
  try {
    await fn();
  } catch (err) {
    thrown = err;
  }
  expect(isCogniPipeError(thrown)).toBe(true);
  const err = thrown as CogniPipeError;
  expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
  return err;
}

describe('HttpNode redirect policy', () => {
  it('follows a same-origin 302 and keeps the Authorization header', async () => {
    mockFetch
      .mockResolvedValueOnce(redirectResponse(302, '/v2/data'))
      .mockResolvedValueOnce(okResponse());

    const output = await new HttpNode().execute(
      { url: 'https://api.example.com/data', headers: { Authorization: 'Bearer keep-me' } },
      mockContext,
    );

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1][0]).toBe('https://api.example.com/v2/data');
    expect(mockFetch.mock.calls[1][1]).toEqual(
      expect.objectContaining({ headers: { Authorization: 'Bearer keep-me' }, redirect: 'manual' }),
    );
    expect(output.status).toBe(200);
  });

  it('uses redirect:manual on the very first hop', async () => {
    mockFetch.mockResolvedValueOnce(okResponse());

    await new HttpNode().execute({ url: 'https://api.example.com/data' }, mockContext);

    expect(mockFetch.mock.calls[0][1]).toEqual(expect.objectContaining({ redirect: 'manual' }));
  });

  it('drops credential headers when a hop leaves the configured origin', async () => {
    mockFetch
      .mockResolvedValueOnce(redirectResponse(302, 'https://cdn.other.com/asset'))
      .mockResolvedValueOnce(okResponse());

    await new HttpNode().execute(
      {
        url: 'https://api.example.com/data',
        headers: {
          Authorization: 'Bearer drop-me',
          Cookie: 'session=drop-me',
          'X-Api-Key': 'drop-me',
          'X-Trace-Id': 'keep-me',
        },
      },
      mockContext,
    );

    expect(mockFetch.mock.calls[1][1]).toEqual(
      expect.objectContaining({ headers: { 'X-Trace-Id': 'keep-me' } }),
    );
  });

  it('refuses an https → http downgrade and never sends the second request', async () => {
    expect.assertions(4);
    mockFetch.mockResolvedValueOnce(redirectResponse(302, 'http://api.example.com/data'));

    const err = await expectStepFailure(() =>
      new HttpNode().execute({ url: 'https://api.example.com/data' }, mockContext),
    );

    expect(err.message).toContain('redirected from https to http');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('refuses a redirect to a non-http protocol', async () => {
    expect.assertions(3);
    mockFetch.mockResolvedValueOnce(redirectResponse(302, 'ftp://files.example.com/x'));

    const err = await expectStepFailure(() =>
      new HttpNode().execute({ url: 'https://api.example.com/data' }, mockContext),
    );

    expect(err.message).toContain('unsupported protocol');
  });

  it('fails when a redirect has no Location header', async () => {
    expect.assertions(3);
    mockFetch.mockResolvedValueOnce(redirectResponse(302));

    const err = await expectStepFailure(() =>
      new HttpNode().execute({ url: 'https://api.example.com/data' }, mockContext),
    );

    expect(err.message).toContain('no Location header');
  });

  it('fails when the Location header cannot be parsed', async () => {
    expect.assertions(3);
    mockFetch.mockResolvedValueOnce(redirectResponse(302, 'http://['));

    const err = await expectStepFailure(() =>
      new HttpNode().execute({ url: 'https://api.example.com/data' }, mockContext),
    );

    expect(err.message).toContain('unparseable Location header');
  });

  it('stops after 5 hops and reports a redirect loop', async () => {
    expect.assertions(4);
    mockFetch.mockResolvedValue(redirectResponse(302, '/loop'));

    const err = await expectStepFailure(() =>
      new HttpNode().execute({ url: 'https://api.example.com/data' }, mockContext),
    );

    expect(err.message).toContain('exceeded 5 redirects');
    expect(mockFetch).toHaveBeenCalledTimes(6);
  });

  it('turns a 303 into GET and drops the body', async () => {
    mockFetch
      .mockResolvedValueOnce(redirectResponse(303, '/result'))
      .mockResolvedValueOnce(okResponse());

    await new HttpNode().execute(
      { url: 'https://api.example.com/submit', method: 'POST', body: '{"a":1}' },
      mockContext,
    );

    expect(mockFetch.mock.calls[1][1]).toEqual(expect.objectContaining({ method: 'GET' }));
    expect(mockFetch.mock.calls[1][1]).not.toHaveProperty('body');
  });

  it.each([301, 302])('turns a %i POST into GET with no body', async status => {
    mockFetch
      .mockResolvedValueOnce(redirectResponse(status, '/result'))
      .mockResolvedValueOnce(okResponse());

    await new HttpNode().execute(
      { url: 'https://api.example.com/submit', method: 'POST', body: '{"a":1}' },
      mockContext,
    );

    expect(mockFetch.mock.calls[1][1]).toEqual(expect.objectContaining({ method: 'GET' }));
    expect(mockFetch.mock.calls[1][1]).not.toHaveProperty('body');
  });

  it('keeps GET as GET across a 302', async () => {
    mockFetch
      .mockResolvedValueOnce(redirectResponse(302, '/next'))
      .mockResolvedValueOnce(okResponse());

    await new HttpNode().execute({ url: 'https://api.example.com/data' }, mockContext);

    expect(mockFetch.mock.calls[1][1]).toEqual(expect.objectContaining({ method: 'GET' }));
  });

  it('preserves method and body across a 307', async () => {
    mockFetch
      .mockResolvedValueOnce(redirectResponse(307, '/submit-v2'))
      .mockResolvedValueOnce(okResponse());

    await new HttpNode().execute(
      { url: 'https://api.example.com/submit', method: 'POST', body: '{"a":1}' },
      mockContext,
    );

    expect(mockFetch.mock.calls[1][1]).toEqual(
      expect.objectContaining({ method: 'POST', body: '{"a":1}' }),
    );
  });

  it('preserves method and body across a 308', async () => {
    mockFetch
      .mockResolvedValueOnce(redirectResponse(308, '/submit-v2'))
      .mockResolvedValueOnce(okResponse());

    await new HttpNode().execute(
      { url: 'https://api.example.com/submit', method: 'PUT', body: '{"a":1}' },
      mockContext,
    );

    expect(mockFetch.mock.calls[1][1]).toEqual(
      expect.objectContaining({ method: 'PUT', body: '{"a":1}' }),
    );
  });

  it('cancels the redirect response body', async () => {
    const first = redirectResponse(302, '/next');
    mockFetch.mockResolvedValueOnce(first).mockResolvedValueOnce(okResponse());

    await new HttpNode().execute({ url: 'https://api.example.com/data' }, mockContext);

    expect((first.body as unknown as { cancel: jest.Mock }).cancel).toHaveBeenCalled();
  });

  it('tolerates a redirect body whose cancel() throws synchronously', async () => {
    const first = redirectResponse(302, '/next');
    (first.body as unknown as { cancel: jest.Mock }).cancel.mockImplementation(() => {
      throw new Error('stream already consumed');
    });
    mockFetch.mockResolvedValueOnce(first).mockResolvedValueOnce(okResponse());

    await expect(
      new HttpNode().execute({ url: 'https://api.example.com/data' }, mockContext),
    ).resolves.toMatchObject({ status: 200 });
  });

  it('swallows an asynchronous cancel() rejection on a redirect body', async () => {
    const first = redirectResponse(302, '/next');
    (first.body as unknown as { cancel: jest.Mock }).cancel.mockImplementation(() =>
      Promise.reject(new Error('stream already destroyed')),
    );
    mockFetch.mockResolvedValueOnce(first).mockResolvedValueOnce(okResponse());

    await expect(
      new HttpNode().execute({ url: 'https://api.example.com/data' }, mockContext),
    ).resolves.toMatchObject({ status: 200 });
    expect((first.body as unknown as { cancel: jest.Mock }).cancel).toHaveBeenCalled();
  });
});

describe('HttpNode error redaction', () => {
  it('redacts a configured credential header value from the message and the cause', async () => {
    expect.assertions(6);
    const token = 'Bearer super-secret-token';
    mockFetch.mockRejectedValueOnce(new Error(`upstream echoed ${token} back`));

    const err = await expectStepFailure(() =>
      new HttpNode().execute(
        { url: 'https://api.example.com/data', headers: { Authorization: token } },
        mockContext,
      ),
    );

    expect(err.message).not.toContain('super-secret-token');
    expect(err.message).toContain('[redacted]');
    expect((err.cause as Error).message).not.toContain('super-secret-token');
    expect((err.cause as Error & { cause?: unknown }).cause).toBeUndefined();
  });

  it('also redacts the bare token when the error echoes it without the scheme', async () => {
    expect.assertions(4);
    mockFetch.mockRejectedValueOnce(new Error('rejected credential super-secret-token'));

    const err = await expectStepFailure(() =>
      new HttpNode().execute(
        {
          url: 'https://api.example.com/data',
          headers: { Authorization: 'Bearer super-secret-token' },
        },
        mockContext,
      ),
    );

    expect(err.message).not.toContain('super-secret-token');
    expect((err.cause as Error).message).not.toContain('super-secret-token');
  });

  it('does not treat a short scheme-stripped value as a secret', async () => {
    expect.assertions(3);
    mockFetch.mockRejectedValueOnce(new Error('bad abc request'));

    const err = await expectStepFailure(() =>
      new HttpNode().execute(
        { url: 'https://api.example.com/data', headers: { Authorization: 'Bearer abc' } },
        mockContext,
      ),
    );

    expect(err.message).toContain('bad abc request');
  });

  it('bounds a very long network error message', async () => {
    expect.assertions(3);
    mockFetch.mockRejectedValueOnce(new Error('e'.repeat(2000)));

    const err = await expectStepFailure(() =>
      new HttpNode().execute({ url: 'https://api.example.com/data' }, mockContext),
    );

    expect(err.message).toContain('[truncated,');
  });
});

describe('HttpNode credential headers', () => {
  const credentialHeaders = {
    Authorization: 'Bearer drop-me-1',
    'X-Auth-Token': 'drop-me-2',
    'Api-Key': 'drop-me-3',
    'X-Goog-Api-Key': 'drop-me-4',
    'Ocp-Apim-Subscription-Key': 'drop-me-5',
  };

  it('drops every credential-style header, and only those, when a hop leaves the origin', async () => {
    mockFetch
      .mockResolvedValueOnce(redirectResponse(302, 'https://cdn.other.com/asset'))
      .mockResolvedValueOnce(okResponse());

    await new HttpNode().execute(
      {
        url: 'https://api.example.com/data',
        headers: { ...credentialHeaders, 'Idempotency-Key': 'keep-1', 'X-Trace-Id': 'keep-2' },
      },
      mockContext,
    );

    expect(mockFetch.mock.calls[1][1]).toEqual(
      expect.objectContaining({ headers: { 'Idempotency-Key': 'keep-1', 'X-Trace-Id': 'keep-2' } }),
    );
  });

  it('redacts a value from any credential-style header, with or without surrounding spaces', async () => {
    expect.assertions(3);
    mockFetch.mockRejectedValueOnce(new Error('echoed drop-me-2 and drop-me-4'));

    const err = await expectStepFailure(() =>
      new HttpNode().execute(
        {
          url: 'https://api.example.com/data',
          headers: { 'X-Auth-Token': ' drop-me-2 ', 'X-Goog-Api-Key': 'drop-me-4' },
        },
        mockContext,
      ),
    );

    expect(err.message).not.toMatch(/drop-me/);
  });

  it('redacts overlapping credentials from two headers completely', async () => {
    expect.assertions(3);
    mockFetch.mockRejectedValueOnce(new Error('echoed abcdefghZZZZ'));

    const err = await expectStepFailure(() =>
      new HttpNode().execute(
        {
          url: 'https://api.example.com/data',
          headers: { Authorization: 'Bearer abcdefgh', 'X-Api-Key': 'efghZZZZ' },
        },
        mockContext,
      ),
    );

    expect(err.message).not.toContain('ZZZZ');
  });
});
