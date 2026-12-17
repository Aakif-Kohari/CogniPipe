import type { IExecutionContext, NodeConfig } from '@cognipipe/types';
import { HttpNode } from '../src/index';

const ctx = {} as IExecutionContext;
const original = global.fetch;
const run = (extra: Record<string, unknown> = {}) =>
  new HttpNode().execute(
    { url: 'https://api.example.com/x', method: 'POST', ...extra } as NodeConfig,
    ctx,
  );

afterEach(() => {
  global.fetch = original;
});

describe('HttpNode outcome and diagnostics', () => {
  it.each([
    { expect: '100-continue' },
    { 'transfer-encoding': 'chunked' },
    { upgrade: 'a' },
    { 'keep-alive': '1' },
    { connection: 'x' },
  ])('rejects %p before sending', async headers => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock;

    await expect(run({ headers })).rejects.toMatchObject({ code: 'NODE_CONFIG_INVALID' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never echoes parser text from a malformed JSON body', async () => {
    const secret = 'abcdefghijklmnopqrstuvwxyz0123456789';
    global.fetch = jest
      .fn()
      .mockResolvedValue(new Response(secret, { headers: { 'content-type': 'application/json' } }));

    const err = await run({ headers: { authorization: secret } }).catch((e: unknown) => e as Error);

    expect(`${(err as Error).message} ${String((err as Error).cause)}`).not.toContain('abcdefghij');
    expect(err).toMatchObject({ context: { outcomeUnknown: true } });
  });

  it('keeps the flag when a redirect is refused after a 303', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 303, headers: { location: 'http://api.example.com/y' } }),
      );

    await expect(run()).rejects.toMatchObject({ context: { outcomeUnknown: true } });
  });

  it('does not flag a connection that was never made', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }));

    const err = await run().catch((e: unknown) => e as { context: Record<string, unknown> });

    expect((err as { context: Record<string, unknown> }).context['outcomeUnknown']).toBeUndefined();
  });
});
