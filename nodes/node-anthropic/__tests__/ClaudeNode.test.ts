import { ClaudeNode } from '../src/index';
import { CogniPipeError, isCogniPipeError, COGNIPIPE_ERROR_CODES } from '@cognipipe/core';
import type { IExecutionContext, NodeConfig } from '@cognipipe/types';

const ORIGINAL_ENV = process.env;
const mockCtx = {} as IExecutionContext;

function mockFetchOnce(body: unknown, init: { ok?: boolean; status?: number } = {}): void {
  const { ok = true, status = 200 } = init;
  global.fetch = jest.fn().mockResolvedValue({
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response);
}

const baseConfig = {
  model: 'claude-sonnet-5',
  prompt: 'Summarize this text',
} as NodeConfig;

const anthropicSuccessBody = {
  content: [{ type: 'text', text: 'Hello from Anthropic' }],
  model: 'claude-sonnet-5',
  usage: { input_tokens: 10, output_tokens: 5 },
};

describe('ClaudeNode', () => {
  let node: ClaudeNode;

  beforeEach(() => {
    node = new ClaudeNode();
    process.env = { ...ORIGINAL_ENV, ANTHROPIC_API_KEY: 'test-key-123' };
    // A developer's own allow-lists must not change what these tests see.
    delete process.env['COGNIPIPE_ALLOWED_ENV_VARS'];
    delete process.env['COGNIPIPE_ALLOWED_HOSTS'];
    jest.resetAllMocks();
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('returns AiNodeOutput with content and fully populated aiMeta on success', async () => {
    mockFetchOnce(anthropicSuccessBody);

    const result = await node.execute(baseConfig, mockCtx);

    expect(result.content).toBe('Hello from Anthropic');
    expect(result.aiMeta).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      modelUsed: 'claude-sonnet-5',
      providerUrlUsed: 'https://api.anthropic.com/v1',
      retryCount: 0,
      fallbackUsed: false,
      completionReason: 'success',
    });
    expect(typeof result.aiMeta.latencyMs).toBe('number');
  });

  it('computes totalTokens === inputTokens + outputTokens (never reads a total_tokens field, which does not exist on the Anthropic response)', async () => {
    mockFetchOnce(anthropicSuccessBody);

    const result = await node.execute(baseConfig, mockCtx);

    expect(result.aiMeta.totalTokens).toBe(result.aiMeta.inputTokens + result.aiMeta.outputTokens);
  });

  it('calls fetch with x-api-key header, not Authorization: Bearer', async () => {
    mockFetchOnce(anthropicSuccessBody);

    await node.execute(baseConfig, mockCtx);

    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-api-key': 'test-key-123',
          'anthropic-version': '2023-06-01',
        }),
      }),
    );
    const callArgs = (global.fetch as jest.Mock).mock.calls[0][1] as {
      headers: Record<string, string>;
    };
    expect(callArgs.headers.Authorization).toBeUndefined();
  });

  it('includes anthropic-version: 2023-06-01 header on every request', async () => {
    mockFetchOnce(anthropicSuccessBody);

    await node.execute(baseConfig, mockCtx);

    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({
        headers: expect.objectContaining({ 'anthropic-version': '2023-06-01' }),
      }),
    );
  });

  it('includes max_tokens in the request body, defaulting to 1024 when omitted from config', async () => {
    mockFetchOnce(anthropicSuccessBody);

    await node.execute(baseConfig, mockCtx);

    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({
        body: expect.stringContaining('"max_tokens":1024'),
      }),
    );
  });

  it('forwards an explicit maxTokens instead of the default', async () => {
    mockFetchOnce(anthropicSuccessBody);

    await node.execute({ ...baseConfig, maxTokens: 2048 } as NodeConfig, mockCtx);

    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({
        body: expect.stringContaining('"max_tokens":2048'),
      }),
    );
  });

  it('accepts claude-haiku-4-5-20251001 and sends it as body.model', async () => {
    mockFetchOnce(anthropicSuccessBody);

    await node.execute(
      { ...baseConfig, model: 'claude-haiku-4-5-20251001' } as NodeConfig,
      mockCtx,
    );

    const callArgs = (global.fetch as jest.Mock).mock.calls[0][1] as {
      body: string;
    };

    expect(JSON.parse(callArgs.body)).toMatchObject({
      model: 'claude-haiku-4-5-20251001',
    });
  });

  it('sends exactly the required request body fields when optional fields are omitted', async () => {
    mockFetchOnce(anthropicSuccessBody);

    await node.execute(baseConfig, mockCtx);

    const callArgs = (global.fetch as jest.Mock).mock.calls[0][1] as {
      body: string;
    };

    expect(JSON.parse(callArgs.body)).toEqual({
      model: 'claude-sonnet-5',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'Summarize this text' }],
    });
  });

  it('includes temperature when it is explicitly configured', async () => {
    mockFetchOnce(anthropicSuccessBody);

    await node.execute(
      { ...baseConfig, model: 'claude-haiku-4-5-20251001', temperature: 0.2 } as NodeConfig,
      mockCtx,
    );

    const callArgs = (global.fetch as jest.Mock).mock.calls[0][1] as {
      body: string;
    };

    expect(JSON.parse(callArgs.body)).toEqual({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 1024,
      temperature: 0.2,
      messages: [{ role: 'user', content: 'Summarize this text' }],
    });
  });

  it('overrides the default Anthropic endpoint with a custom baseUrl', async () => {
    mockFetchOnce(anthropicSuccessBody);

    await node.execute(
      { ...baseConfig, baseUrl: 'https://gateway.example.com/v1' } as NodeConfig,
      mockCtx,
    );

    expect(global.fetch).toHaveBeenCalledWith(
      'https://gateway.example.com/v1/messages',
      expect.anything(),
    );
  });

  it('does not double the slash when baseUrl ends with "/"', async () => {
    mockFetchOnce(anthropicSuccessBody);
    await node.execute(
      { ...baseConfig, baseUrl: 'https://gateway.example.com/v1/' } as NodeConfig,
      mockCtx,
    );
    expect(global.fetch).toHaveBeenCalledWith(
      'https://gateway.example.com/v1/messages',
      expect.anything(),
    );
  });

  it('preserves a query string on baseUrl', async () => {
    mockFetchOnce(anthropicSuccessBody);
    await node.execute(
      { ...baseConfig, baseUrl: 'https://gw.example.com/v1?api-version=2024' } as NodeConfig,
      mockCtx,
    );
    expect(global.fetch).toHaveBeenCalledWith(
      'https://gw.example.com/v1/messages?api-version=2024',
      expect.anything(),
    );
  });

  it("throws CogniPipeError(NODE_CONFIG_INVALID) when temperature > 1 (Anthropic range is 0-1, not OpenAI's 0-2)", async () => {
    await expect(
      node.execute({ ...baseConfig, temperature: 1.5 } as NodeConfig, mockCtx),
    ).rejects.toMatchObject({ code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each([0, -1])(
    'throws CogniPipeError(NODE_CONFIG_INVALID) when maxTokens is %s',
    async maxTokens => {
      await expect(
        node.execute({ ...baseConfig, maxTokens } as NodeConfig, mockCtx),
      ).rejects.toMatchObject({
        code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID,
      });

      expect(global.fetch).not.toHaveBeenCalled();
    },
  );

  it('throws CogniPipeError(NODE_CONFIG_INVALID) when temperature is below 0', async () => {
    await expect(
      node.execute({ ...baseConfig, temperature: -0.1 } as NodeConfig, mockCtx),
    ).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID,
    });

    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('accepts temperature at the upper bound of 1', async () => {
    mockFetchOnce(anthropicSuccessBody);

    await expect(
      node.execute({ ...baseConfig, temperature: 1 } as NodeConfig, mockCtx),
    ).resolves.toBeDefined();
  });

  it('throws CogniPipeError(NODE_CONFIG_INVALID) when apiKeyEnv points to an unset variable', async () => {
    delete process.env.ANTHROPIC_API_KEY;

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID,
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('throws CogniPipeError(NODE_CONFIG_INVALID) for an invalid model', async () => {
    await expect(
      node.execute({ ...baseConfig, model: 'claude-4-opus' } as unknown as NodeConfig, mockCtx),
    ).rejects.toBeInstanceOf(CogniPipeError);
  });

  it('reads the API key from a custom apiKeyEnv and sends it as x-api-key', async () => {
    process.env.MY_CLAUDE_KEY = 'custom-test-key';
    mockFetchOnce(anthropicSuccessBody);

    await node.execute({ ...baseConfig, apiKeyEnv: 'MY_CLAUDE_KEY' } as NodeConfig, mockCtx);

    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-api-key': 'custom-test-key',
        }),
      }),
    );
  });

  it('throws CogniPipeError(NODE_CONFIG_INVALID) for an empty prompt', async () => {
    await expect(
      node.execute({ ...baseConfig, prompt: '' } as NodeConfig, mockCtx),
    ).rejects.toBeInstanceOf(CogniPipeError);
  });

  it('throws CogniPipeError(NODE_CONFIG_INVALID) when streaming is requested', async () => {
    await expect(
      node.execute({ ...baseConfig, streaming: true } as NodeConfig, mockCtx),
    ).rejects.toMatchObject({ code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('accepts an explicit streaming: false configuration', async () => {
    mockFetchOnce(anthropicSuccessBody);

    await expect(
      node.execute({ ...baseConfig, streaming: false } as NodeConfig, mockCtx),
    ).resolves.toBeDefined();

    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('throws CogniPipeError(NODE_CONFIG_INVALID) when baseUrl is not https', async () => {
    await expect(
      node.execute({ ...baseConfig, baseUrl: 'http://insecure.local/v1' } as NodeConfig, mockCtx),
    ).rejects.toMatchObject({ code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('throws CogniPipeError(STEP_EXECUTION_FAILED) with status code when Anthropic returns non-2xx', async () => {
    mockFetchOnce({ error: 'rate limited' }, { ok: false, status: 429 });

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      message: expect.stringContaining('429'),
    });
  });

  it('surfaces HTTP 429 immediately without retrying (RetryManager is not wired in yet)', async () => {
    expect.assertions(4);
    mockFetchOnce({ error: 'rate limited' }, { ok: false, status: 429 });

    try {
      await node.execute(baseConfig, mockCtx);
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect((err as CogniPipeError).message).toContain('429');
    }
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('truncates an oversized provider error body in the message', async () => {
    expect.assertions(3);
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({}),
      text: async () => 'x'.repeat(5_000),
    } as unknown as Response);
    try {
      await node.execute(baseConfig, mockCtx);
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).message).toContain('truncated');
      expect((err as CogniPipeError).message.length).toBeLessThan(700);
    }
  });

  it('throws CogniPipeError(STEP_EXECUTION_FAILED) on network failure', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
    });
  });

  it('exposes cogniNodeMeta.type as @cognipipe/node-anthropic', () => {
    expect(
      (ClaudeNode as unknown as { cogniNodeMeta?: { type: string } }).cogniNodeMeta?.type,
    ).toBe('@cognipipe/node-anthropic');
  });

  it('throws CogniPipeError(STEP_EXECUTION_FAILED) when the response body is malformed', async () => {
    mockFetchOnce({ content: [] }); // missing usage

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
    });
  });

  it('throws STEP_EXECUTION_FAILED when no text block is returned', async () => {
    expect.assertions(2);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        content: [{ type: 'tool_use', id: '1', name: 'test', input: {} }],
        model: 'claude-sonnet-5',
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    } as unknown as Response);
    try {
      await node.execute(baseConfig, mockCtx);
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
    }
  });

  it.each([
    {
      name: 'content is not an array',
      body: {
        content: 'not-an-array',
        model: 'claude-sonnet-5',
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    },
    {
      name: 'model is missing',
      body: {
        content: [{ type: 'text', text: 'ok' }],
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    },
    {
      name: 'usage is missing',
      body: {
        content: [{ type: 'text', text: 'ok' }],
        model: 'claude-sonnet-5',
      },
    },
    {
      name: 'usage.output_tokens is missing',
      body: {
        content: [{ type: 'text', text: 'ok' }],
        model: 'claude-sonnet-5',
        usage: { input_tokens: 10 },
      },
    },
    {
      name: 'usage.input_tokens is a string',
      body: {
        content: [{ type: 'text', text: 'ok' }],
        model: 'claude-sonnet-5',
        usage: { input_tokens: '10', output_tokens: 5 },
      },
    },
  ])('throws STEP_EXECUTION_FAILED when $name', async ({ body }) => {
    mockFetchOnce(body);

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('returns the first text block when tool_use appears before multiple text blocks', async () => {
    mockFetchOnce({
      content: [
        { type: 'tool_use', id: '1', name: 'test', input: {} },
        { type: 'text', text: 'A' },
        { type: 'text', text: 'B' },
      ],
      model: 'claude-sonnet-5',
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    const result = await node.execute(baseConfig, mockCtx);

    expect(result.content).toBe('A');
  });

  it('populates aiMeta from the response model and reports latency without retry or fallback', async () => {
    mockFetchOnce({
      content: [{ type: 'text', text: 'Hello from Anthropic' }],
      model: 'claude-haiku-4-5-20251001',
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    const result = await node.execute(
      { ...baseConfig, model: 'claude-sonnet-5' } as NodeConfig,
      mockCtx,
    );

    expect(result.aiMeta).toMatchObject({
      modelUsed: 'claude-haiku-4-5-20251001',
      retryCount: 0,
      fallbackUsed: false,
      completionReason: 'success',
    });
    expect(typeof result.aiMeta.latencyMs).toBe('number');
    expect(result.aiMeta.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.aiMeta.estimatedCostUsd).toBeUndefined();
    expect(result.aiMeta.fallbackProviderUsed).toBeUndefined();
  });

  it('throws CogniPipeError(STEP_EXECUTION_FAILED) when the response body is not valid JSON', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
      text: async () => '',
    } as unknown as Response);

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
    });
  });

  it('throws CogniPipeError(STEP_EXECUTION_FAILED) when the request times out', async () => {
    jest.useFakeTimers();

    global.fetch = jest.fn().mockImplementation((_url, init) => {
      return new Promise((_resolve, reject) => {
        if (init?.signal) {
          init.signal.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }
      });
    });

    const executePromise = node.execute(baseConfig, mockCtx);

    jest.advanceTimersByTime(30_000);

    await expect(executePromise).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      message: expect.stringContaining('timed out'),
    });

    jest.useRealTimers();
  });

  it('throws a timeout error when the response body read is aborted', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new DOMException('The operation was aborted.', 'AbortError');
      },
      text: async () => '',
    } as unknown as Response);

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      message: expect.stringContaining('timed out'),
    });
  });

  it('throws CogniPipeError(STEP_EXECUTION_FAILED) with a stringified message on a non-Error fetch rejection', async () => {
    global.fetch = jest.fn().mockRejectedValue('raw string failure');

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      message: expect.stringContaining('raw string failure'),
    });
  });

  it('throws CogniPipeError(STEP_EXECUTION_FAILED) with a stringified message when response.json() rejects with a non-Error', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw 'raw json failure';
      },
      text: async () => '',
    } as unknown as Response);

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      message: expect.stringContaining('raw json failure'),
    });
  });
});

describe('ClaudeNode limits', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv, ANTHROPIC_API_KEY: 'test-key-123' };
    delete process.env['COGNIPIPE_ALLOWED_ENV_VARS'];
    delete process.env['COGNIPIPE_ALLOWED_HOSTS'];
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('rejects a temperature that claude-sonnet-5 does not accept, before any request', async () => {
    global.fetch = jest.fn();

    await expect(
      new ClaudeNode().execute({ ...baseConfig, temperature: 0.2 } as NodeConfig, mockCtx),
    ).rejects.toMatchObject({ code: 'NODE_CONFIG_INVALID' });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['partial text', [{ type: 'text', text: 'cut' }]],
    ['no content', []],
  ])('fails, without retry, when maxTokens is reached with %s', async (_label, content) => {
    mockFetchOnce({ ...anthropicSuccessBody, content, stop_reason: 'max_tokens' });

    await expect(new ClaudeNode().execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: 'STEP_EXECUTION_FAILED',
      message: expect.stringContaining('maxTokens'),
      context: { maxTokens: 1024, retryable: false },
    });
  });
});
