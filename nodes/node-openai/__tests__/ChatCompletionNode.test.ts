import { ChatCompletionNode } from '../src/ChatCompletionNode.js';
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
  model: 'gpt-4o',
  prompt: 'Summarize this text',
} as NodeConfig;

const openAiSuccessBody = {
  choices: [{ message: { content: 'Hello from OpenAI' } }],
  model: 'gpt-4o-2024-11-20',
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
};

describe('ChatCompletionNode', () => {
  let node: ChatCompletionNode;

  beforeEach(() => {
    node = new ChatCompletionNode();
    process.env = { ...ORIGINAL_ENV, OPENAI_API_KEY: 'test-key-123' };
    // A developer's own allow-lists must not change what these tests see.
    delete process.env['COGNIPIPE_ALLOWED_ENV_VARS'];
    delete process.env['COGNIPIPE_ALLOWED_HOSTS'];
    jest.resetAllMocks();
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('returns AiNodeOutput with content and fully populated aiMeta on success', async () => {
    mockFetchOnce(openAiSuccessBody);

    const result = await node.execute(baseConfig, mockCtx);

    expect(result.content).toBe('Hello from OpenAI');
    expect(result.aiMeta).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      modelUsed: 'gpt-4o-2024-11-20',
      providerUrlUsed: 'https://api.openai.com/v1',
      retryCount: 0,
      fallbackUsed: false,
      completionReason: 'success',
    });
    expect(typeof result.aiMeta.latencyMs).toBe('number');
  });

  it('satisfies totalTokens === inputTokens + outputTokens', async () => {
    mockFetchOnce(openAiSuccessBody);

    const result = await node.execute(baseConfig, mockCtx);

    expect(result.aiMeta.totalTokens).toBe(result.aiMeta.inputTokens + result.aiMeta.outputTokens);
  });

  it('calls fetch with Authorization: Bearer <key from env>, never the raw config value', async () => {
    mockFetchOnce(openAiSuccessBody);

    await node.execute(baseConfig, mockCtx);

    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.openai.com/v1/chat/completions',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer test-key-123' }),
      }),
    );
  });

  it('overrides the default OpenAI endpoint with a custom baseUrl', async () => {
    mockFetchOnce(openAiSuccessBody);

    await node.execute(
      { ...baseConfig, baseUrl: 'https://gateway.example.com/v1' } as NodeConfig,
      mockCtx,
    );

    expect(global.fetch).toHaveBeenCalledWith(
      'https://gateway.example.com/v1/chat/completions',
      expect.anything(),
    );
  });

  it('does not double the slash when baseUrl ends with "/"', async () => {
    mockFetchOnce(openAiSuccessBody);
    await node.execute(
      { ...baseConfig, baseUrl: 'https://gateway.example.com/v1/' } as NodeConfig,
      mockCtx,
    );
    expect(global.fetch).toHaveBeenCalledWith(
      'https://gateway.example.com/v1/chat/completions',
      expect.anything(),
    );
  });

  it('preserves a query string on baseUrl', async () => {
    mockFetchOnce(openAiSuccessBody);
    await node.execute(
      { ...baseConfig, baseUrl: 'https://gw.example.com/v1?api-version=2024' } as NodeConfig,
      mockCtx,
    );
    expect(global.fetch).toHaveBeenCalledWith(
      'https://gw.example.com/v1/chat/completions?api-version=2024',
      expect.anything(),
    );
  });

  it('throws CogniPipeError(NODE_CONFIG_INVALID) when apiKeyEnv points to an unset variable', async () => {
    delete process.env.OPENAI_API_KEY;

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID,
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('throws CogniPipeError(NODE_CONFIG_INVALID) for an invalid model', async () => {
    await expect(
      node.execute({ ...baseConfig, model: 'gpt-5-turbo' } as unknown as NodeConfig, mockCtx),
    ).rejects.toBeInstanceOf(CogniPipeError);
  });

  it('throws CogniPipeError(NODE_CONFIG_INVALID) for an empty prompt', async () => {
    await expect(
      node.execute({ ...baseConfig, prompt: '' } as NodeConfig, mockCtx),
    ).rejects.toBeInstanceOf(CogniPipeError);
  });

  it('throws CogniPipeError(STEP_EXECUTION_FAILED) with status code when OpenAI returns non-2xx', async () => {
    mockFetchOnce({ error: 'rate limited' }, { ok: false, status: 429 });

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      message: expect.stringContaining('429'),
    });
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

  it('exposes cogniNodeMeta.type as @cognipipe/node-openai', () => {
    expect(
      (ChatCompletionNode as unknown as { cogniNodeMeta?: { type: string } }).cogniNodeMeta?.type,
    ).toBe('@cognipipe/node-openai');
  });

  it('throws CogniPipeError(NODE_CONFIG_INVALID) when streaming is requested', async () => {
    await expect(
      node.execute({ ...baseConfig, streaming: true } as NodeConfig, mockCtx),
    ).rejects.toMatchObject({ code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('throws CogniPipeError(STEP_EXECUTION_FAILED) when the response body is malformed', async () => {
    mockFetchOnce({ choices: [] }); // missing message content + usage

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
    });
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

  it('throws CogniPipeError(NODE_CONFIG_INVALID) when baseUrl is not https', async () => {
    await expect(
      node.execute({ ...baseConfig, baseUrl: 'http://insecure.local/v1' } as NodeConfig, mockCtx),
    ).rejects.toMatchObject({ code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID });
    expect(global.fetch).not.toHaveBeenCalled();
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

  it('throws CogniPipeError(STEP_EXECUTION_FAILED) when total_tokens does not match the sum of prompt and completion tokens', async () => {
    mockFetchOnce({
      choices: [{ message: { content: 'Hello' } }],
      model: 'gpt-4o',
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 20 },
    });

    await expect(node.execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
    });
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

describe('ChatCompletionNode token limit', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv, OPENAI_API_KEY: 'test-key-123' };
    delete process.env['COGNIPIPE_ALLOWED_ENV_VARS'];
    delete process.env['COGNIPIPE_ALLOWED_HOSTS'];
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it.each([
    ['partial text', 'cut'],
    ['no content', null],
  ])('fails, without retry, when the reply is cut off with %s', async (_label, content) => {
    mockFetchOnce({
      ...openAiSuccessBody,
      choices: [{ message: { content }, finish_reason: 'length' }],
    });

    await expect(new ChatCompletionNode().execute(baseConfig, mockCtx)).rejects.toMatchObject({
      code: 'STEP_EXECUTION_FAILED',
      message: expect.stringContaining('token limit'),
      context: { retryable: false },
    });
  });
});
