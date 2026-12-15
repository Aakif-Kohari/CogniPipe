import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { IExecutionContext, NodeConfig } from '@cognipipe/types';
import { HttpNode } from '../src/HttpNode.js';

const ctx = {} as IExecutionContext;
const ORIGINAL_FETCH = global.fetch;

async function followOnce(status: number, method: string): Promise<RequestInit> {
  const fetchMock = jest
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status, headers: { location: '/next' } }))
    .mockResolvedValueOnce(new Response('ok'));
  global.fetch = fetchMock;

  await new HttpNode().execute(
    {
      url: 'https://a.example/start',
      method,
      body: '{}',
      headers: { 'Content-Type': 'application/json', 'Content-Length': '2', 'X-Trace': '1' },
    } as NodeConfig,
    ctx,
  );

  return fetchMock.mock.calls[1]?.[1] as RequestInit;
}

describe('HttpNode redirect method handling', () => {
  afterEach(() => {
    global.fetch = ORIGINAL_FETCH;
  });

  it.each([
    [301, 'PUT'],
    [302, 'PATCH'],
    [302, 'DELETE'],
  ])('keeps the method on a %s after %s', async (status, method) => {
    expect((await followOnce(status, method)).method).toBe(method);
  });

  it('drops body headers when a 303 turns a POST into GET', async () => {
    const next = await followOnce(303, 'POST');

    expect(next.method).toBe('GET');
    expect(next.body).toBeUndefined();
    expect(next.headers).toEqual({ 'X-Trace': '1' });
  });
});
