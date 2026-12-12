import { HttpNode, type HttpNodeOutput } from '../src/index';
import type { IExecutionContext } from '@cognipipe/types';
import { CogniPipeError, isCogniPipeError, COGNIPIPE_ERROR_CODES } from '@cognipipe/core';

// Mock fetch before each test
const mockFetch = jest.fn();

beforeAll(() => {
  Object.defineProperty(globalThis, 'fetch', { writable: true, value: mockFetch });
});

afterAll(() => {
  Object.defineProperty(globalThis, 'fetch', { writable: true, value: undefined });
});

beforeEach(() => {
  mockFetch.mockReset();
});

// Helper to create a mock Response
function mockResponse(
  options: {
    status?: number;
    statusText?: string;
    contentType?: string;
    body?: unknown;
  } = {},
): Response {
  const { status = 200, statusText = 'OK', contentType = 'application/json', body = {} } = options;

  return {
    status,
    statusText,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'content-type': contentType }),
    json: jest.fn(async () => body),
    text: jest.fn(async () => JSON.stringify(body)),
  } as unknown as Response;
}

// Mock execution context
const mockContext = {} as unknown as IExecutionContext;

describe('HttpNode', () => {
  describe('class metadata', () => {
    it('should have cogniNodeMeta with type and version', () => {
      expect(HttpNode.cogniNodeMeta).toBeDefined();
      expect(HttpNode.cogniNodeMeta?.type).toBe('@cognipipe/node-http');
      expect(HttpNode.cogniNodeMeta?.version).toBe('1.0.0');
    });

    it('should be instance of BaseNode', () => {
      const node = new HttpNode();
      // Check that the node has the expected BaseNode methods
      expect(typeof node.execute).toBe('function');
    });
  });

  describe('happy path: GET request', () => {
    it('should make a GET request and return parsed response', async () => {
      const mockResp = mockResponse({ status: 200, body: { result: 'success' } });
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      const output = (await node.execute(
        {
          url: 'https://api.example.com/data',
          method: 'GET',
        },
        mockContext,
      )) as HttpNodeOutput;

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.example.com/data',
        expect.objectContaining({
          method: 'GET',
          signal: expect.anything(),
        }),
      );
      expect(mockFetch).toHaveBeenCalledWith(
        expect.anything(),
        expect.not.objectContaining({ body: expect.anything() }),
      );
      expect(output.status).toBe(200);
      expect(output.statusText).toBe('OK');
      expect(output.ok).toBe(true);
      expect(output.body).toEqual({ result: 'success' });
    });

    it('should use default method GET when omitted', async () => {
      const mockResp = mockResponse();
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      await node.execute(
        {
          url: 'https://api.example.com/data',
        },
        mockContext,
      );

      expect(mockFetch).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ method: 'GET' }),
      );
    });
  });

  describe('happy path: POST request', () => {
    it('should make a POST request with body', async () => {
      const mockResp = mockResponse({ status: 201, body: { id: 1 } });
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      const output = (await node.execute(
        {
          url: 'https://api.example.com/data',
          method: 'POST',
          body: JSON.stringify({ name: 'test' }),
          headers: { 'Content-Type': 'application/json' },
        },
        mockContext,
      )) as HttpNodeOutput;

      expect(mockFetch).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ name: 'test' }),
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      expect(output.status).toBe(201);
      expect(output.body).toEqual({ id: 1 });
    });

    it('should omit body for GET request even if body is provided', async () => {
      const mockResp = mockResponse();
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      await node.execute(
        {
          url: 'https://api.example.com/data',
          method: 'GET',
          body: 'should be ignored',
        },
        mockContext,
      );

      const callArgs = mockFetch.mock.calls[0];
      expect(callArgs[1]).not.toHaveProperty('body');
    });

    it('should omit body for DELETE request even if body is provided', async () => {
      const mockResp = mockResponse();
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      await node.execute(
        {
          url: 'https://api.example.com/data',
          method: 'DELETE',
          body: 'should be ignored',
        },
        mockContext,
      );

      const callArgs = mockFetch.mock.calls[0];
      expect(callArgs[1]).not.toHaveProperty('body');
    });
  });

  describe('happy path: response content-type handling', () => {
    it('should parse JSON response when content-type includes application/json', async () => {
      const mockResp = mockResponse({
        contentType: 'application/json; charset=utf-8',
        body: { key: 'value' },
      });
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      const output = (await node.execute(
        { url: 'https://api.example.com/data' },
        mockContext,
      )) as HttpNodeOutput;

      expect(output.body).toEqual({ key: 'value' });
      expect(typeof output.body).toBe('object');
    });

    it('should return text as string when content-type is not JSON', async () => {
      const mockResp = mockResponse({
        contentType: 'text/plain',
        body: 'plain text response',
      });
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      const output = (await node.execute(
        { url: 'https://api.example.com/data' },
        mockContext,
      )) as HttpNodeOutput;

      expect(typeof output.body).toBe('string');
      expect(output.body).toBe(JSON.stringify('plain text response'));
    });

    it('should fall back to an empty content-type when the header is absent', async () => {
      const mockResp = {
        status: 200,
        statusText: 'OK',
        ok: true,
        headers: new Headers(), // no content-type set at all
        json: jest.fn(),
        text: jest.fn(async () => 'raw body'),
      } as unknown as Response;
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      const output = (await node.execute(
        { url: 'https://api.example.com/data' },
        mockContext,
      )) as HttpNodeOutput;

      expect(output.body).toBe('raw body');
    });
  });

  describe('happy path: response status codes', () => {
    it('should return ok: true for 2xx status', async () => {
      const mockResp = mockResponse({ status: 200 });
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      const output = (await node.execute(
        { url: 'https://api.example.com/data' },
        mockContext,
      )) as HttpNodeOutput;

      expect(output.ok).toBe(true);
    });

    it('should return ok: false for 4xx status', async () => {
      const mockResp = mockResponse({ status: 404, statusText: 'Not Found' });
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      const output = (await node.execute(
        { url: 'https://api.example.com/data' },
        mockContext,
      )) as HttpNodeOutput;

      expect(output.ok).toBe(false);
      expect(output.status).toBe(404);
      expect(output.statusText).toBe('Not Found');
    });

    it('should return ok: false for 5xx status', async () => {
      const mockResp = mockResponse({ status: 500, statusText: 'Internal Server Error' });
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      const output = (await node.execute(
        { url: 'https://api.example.com/data' },
        mockContext,
      )) as HttpNodeOutput;

      expect(output.ok).toBe(false);
      expect(output.status).toBe(500);
    });
  });

  describe('happy path: headers handling', () => {
    it('should include custom headers in request', async () => {
      const mockResp = mockResponse();
      mockFetch.mockResolvedValueOnce(mockResp);

      const customHeaders = {
        Authorization: 'Bearer token123',
        'X-Custom-Header': 'custom-value',
      };

      const node = new HttpNode();
      await node.execute(
        {
          url: 'https://api.example.com/data',
          headers: customHeaders,
        },
        mockContext,
      );

      expect(mockFetch).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ headers: customHeaders }),
      );
    });

    it('should return response headers as plain Record<string, string>', async () => {
      const mockResp = mockResponse();
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      const output = (await node.execute(
        { url: 'https://api.example.com/data' },
        mockContext,
      )) as HttpNodeOutput;

      expect(output.headers).toBeDefined();
      expect(typeof output.headers).toBe('object');
      expect(output.headers instanceof Headers).toBe(false);
    });
  });

  describe('happy path: timeout defaults', () => {
    it('should use a default timeout of 30000ms when omitted from config', async () => {
      const mockResp = mockResponse();
      mockFetch.mockResolvedValueOnce(mockResp);

      const setTimeoutSpy = jest.spyOn(global, 'setTimeout');

      const node = new HttpNode();
      await node.execute({ url: 'https://api.example.com/data' }, mockContext);

      expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 30000);
      setTimeoutSpy.mockRestore();
    });

    it.each([100, 30000])('should accept the %ims timeout boundary', async timeout => {
      const mockResp = mockResponse();
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      await expect(
        node.execute({ url: 'https://api.example.com/data', timeout }, mockContext),
      ).resolves.toMatchObject({ status: 200 });
    });
  });

  describe('HTTP methods: PUT, DELETE, PATCH', () => {
    it('should support PUT method', async () => {
      const mockResp = mockResponse({ status: 200 });
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      await node.execute(
        {
          url: 'https://api.example.com/data/1',
          method: 'PUT',
          body: JSON.stringify({ updated: true }),
        },
        mockContext,
      );

      expect(mockFetch).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ method: 'PUT', body: JSON.stringify({ updated: true }) }),
      );
    });

    it('should support PATCH method', async () => {
      const mockResp = mockResponse({ status: 200 });
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      await node.execute(
        {
          url: 'https://api.example.com/data/1',
          method: 'PATCH',
          body: JSON.stringify({ field: 'value' }),
        },
        mockContext,
      );

      expect(mockFetch).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ method: 'PATCH' }),
      );
    });

    it('should support DELETE method without body', async () => {
      const mockResp = mockResponse({ status: 204 });
      mockFetch.mockResolvedValueOnce(mockResp);

      const node = new HttpNode();
      await node.execute(
        {
          url: 'https://api.example.com/data/1',
          method: 'DELETE',
        },
        mockContext,
      );

      expect(mockFetch).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ method: 'DELETE' }),
      );
    });
  });

  describe('config validation errors', () => {
    it('should throw NODE_CONFIG_INVALID when url is missing', async () => {
      expect.assertions(2);
      const node = new HttpNode();
      try {
        await node.execute({}, mockContext);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      }
    });

    it('should throw NODE_CONFIG_INVALID when url is not a valid URL', async () => {
      expect.assertions(2);
      const node = new HttpNode();
      try {
        await node.execute({ url: 'not-a-url' }, mockContext);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      }
    });

    it('should throw NODE_CONFIG_INVALID when method is invalid', async () => {
      expect.assertions(2);
      const node = new HttpNode();
      try {
        await node.execute({ url: 'https://api.example.com', method: 'INVALID' }, mockContext);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      }
    });

    it('should throw NODE_CONFIG_INVALID when timeout is 99ms', async () => {
      expect.assertions(2);
      const node = new HttpNode();
      try {
        await node.execute({ url: 'https://api.example.com', timeout: 99 }, mockContext);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      }
    });

    it('should throw NODE_CONFIG_INVALID when timeout is 30001ms', async () => {
      expect.assertions(2);
      const node = new HttpNode();
      try {
        await node.execute({ url: 'https://api.example.com', timeout: 30001 }, mockContext);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      }
    });
  });

  describe('protocol enforcement', () => {
    it('rejects ftp:// URLs with NODE_CONFIG_INVALID', async () => {
      expect.assertions(2);
      const node = new HttpNode();
      try {
        await node.execute({ url: 'ftp://example.com/x' }, mockContext);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      }
    });

    it('rejects file:// URLs with NODE_CONFIG_INVALID', async () => {
      expect.assertions(2);
      const node = new HttpNode();
      try {
        await node.execute({ url: 'file:///etc/passwd' }, mockContext);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      }
    });
  });

  describe('network errors', () => {
    it('should throw STEP_EXECUTION_FAILED on fetch error', async () => {
      expect.assertions(2);
      mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));

      const node = new HttpNode();
      try {
        await node.execute({ url: 'https://api.example.com' }, mockContext);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      }
    });

    it('should include url in error message on fetch error', async () => {
      expect.assertions(1);
      mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));

      const node = new HttpNode();
      try {
        await node.execute({ url: 'https://api.example.com/data' }, mockContext);
      } catch (err) {
        expect((err as CogniPipeError).message).toContain('https://api.example.com/data');
      }
    });

    it('should throw STEP_EXECUTION_FAILED with a stringified message on a non-Error fetch rejection', async () => {
      expect.assertions(2);
      mockFetch.mockRejectedValueOnce('raw string failure');

      const node = new HttpNode();
      try {
        await node.execute({ url: 'https://api.example.com' }, mockContext);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).message).toContain('raw string failure');
      }
    });
  });

  describe('timeout handling', () => {
    it('should abort request on timeout', async () => {
      expect.assertions(2);
      mockFetch.mockImplementationOnce(
        (_url: string, options: RequestInit) =>
          new Promise((_resolve, reject) => {
            options.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      );

      const node = new HttpNode();
      try {
        await node.execute({ url: 'https://api.example.com', timeout: 100 }, mockContext);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).message).toContain('timed out');
      }
    });

    it('should include timeout value in error message on timeout', async () => {
      expect.assertions(1);
      const url = 'https://api.example.com';
      mockFetch.mockImplementationOnce(
        (_url: string, options: RequestInit) =>
          new Promise((_resolve, reject) => {
            options.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      );

      const node = new HttpNode();
      try {
        await node.execute({ url, timeout: 150 }, mockContext);
      } catch (err) {
        expect((err as CogniPipeError).message).toBe(
          `HTTP request to "${url}" timed out after 150ms.`,
        );
      }
    });

    it('should clear timeout in finally block', async () => {
      const mockResp = mockResponse();
      mockFetch.mockResolvedValueOnce(mockResp);

      const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout');
      const node = new HttpNode();
      await node.execute({ url: 'https://api.example.com' }, mockContext);

      expect(clearTimeoutSpy).toHaveBeenCalled();
      clearTimeoutSpy.mockRestore();
    });
  });
  describe('Set-Cookie response capture', () => {
    function mockResponseWithHeaders(responseHeaders: Headers): void {
      const response = mockResponse();
      Object.defineProperty(response, 'headers', { value: responseHeaders });
      mockFetch.mockResolvedValueOnce(response);
    }

    it('returns every Set-Cookie value in order when captureSetCookie is enabled', async () => {
      const responseHeaders = new Headers([
        ['content-type', 'application/json'],
        ['set-cookie', 'a=1; Path=/'],
        ['set-cookie', 'b=2; HttpOnly'],
      ]);
      const expectedHeaders = Object.fromEntries(responseHeaders.entries());
      mockResponseWithHeaders(responseHeaders);

      const output = await new HttpNode().execute(
        { url: 'https://api.example.com/data', captureSetCookie: true },
        mockContext,
      );

      expect(output.setCookie).toEqual(['a=1; Path=/', 'b=2; HttpOnly']);
      expect(output.headers).toEqual(expectedHeaders);
    });

    it('returns an empty array when capture is enabled and no cookies are present', async () => {
      mockResponseWithHeaders(new Headers({ 'content-type': 'application/json' }));

      const output = await new HttpNode().execute(
        { url: 'https://api.example.com/data', captureSetCookie: true },
        mockContext,
      );

      expect(output.setCookie).toEqual([]);
    });

    it('omits setCookie when the option is not provided', async () => {
      mockResponseWithHeaders(
        new Headers([
          ['content-type', 'application/json'],
          ['set-cookie', 'session=secret'],
        ]),
      );

      const output = await new HttpNode().execute(
        { url: 'https://api.example.com/data' },
        mockContext,
      );

      expect('setCookie' in output).toBe(false);
    });

    it('omits setCookie when captureSetCookie is explicitly false', async () => {
      mockResponseWithHeaders(
        new Headers([
          ['content-type', 'application/json'],
          ['set-cookie', 'session=secret'],
        ]),
      );

      const output = await new HttpNode().execute(
        { url: 'https://api.example.com/data', captureSetCookie: false },
        mockContext,
      );

      expect('setCookie' in output).toBe(false);
    });

    it('preserves commas in Expires attributes without splitting cookie values', async () => {
      const expiresCookie = 'session=abc; Expires=Wed, 21 Oct 2026 07:28:00 GMT';
      mockResponseWithHeaders(
        new Headers([
          ['content-type', 'application/json'],
          ['set-cookie', expiresCookie],
          ['set-cookie', 'theme=dark'],
        ]),
      );

      const output = await new HttpNode().execute(
        { url: 'https://api.example.com/data', captureSetCookie: true },
        mockContext,
      );

      expect(output.setCookie).toEqual([expiresCookie, 'theme=dark']);
    });

    it('rejects a non-boolean captureSetCookie value with NODE_CONFIG_INVALID', async () => {
      expect.assertions(2);
      let caught: unknown;

      try {
        await new HttpNode().execute(
          { url: 'https://api.example.com/data', captureSetCookie: 'yes' },
          mockContext,
        );
      } catch (error) {
        caught = error;
      }

      expect(isCogniPipeError(caught)).toBe(true);
      expect(caught).toMatchObject({ code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID });
    });
  });
});
