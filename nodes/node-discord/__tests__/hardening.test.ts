import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { IExecutionContext, NodeConfig } from '@cognipipe/types';
import { isCogniPipeError, isOutcomeUnknown } from '@cognipipe/core';
import type { CogniPipeError } from '@cognipipe/core';
import { SendMessageNode } from '../src/SendMessageNode.js';

const TOKEN = 'abcDEF123456_token-xyz';
const WEBHOOK_URL = `https://discord.com/api/webhooks/123456789012345678/${TOKEN}`;
const ctx = {} as IExecutionContext;
const config = { content: 'hello' } as NodeConfig;
const ORIGINAL_ENV = process.env;
const ORIGINAL_FETCH = global.fetch;

async function failure(): Promise<CogniPipeError> {
  try {
    await new SendMessageNode().execute(config, ctx);
  } catch (err) {
    if (isCogniPipeError(err)) {
      return err;
    }
    throw err;
  }
  throw new Error('expected a failure');
}

describe('SendMessageNode outcomeUnknown', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, DISCORD_WEBHOOK_URL: WEBHOOK_URL };
    delete process.env['COGNIPIPE_ALLOWED_ENV_VARS'];
    delete process.env['COGNIPIPE_ALLOWED_HOSTS'];
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    global.fetch = ORIGINAL_FETCH;
  });

  it('flags a transport failure', async () => {
    global.fetch = jest.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));

    expect(isOutcomeUnknown(await failure())).toBe(true);
  });

  it.each([500, 502, 503])('flags an HTTP %i', async status => {
    global.fetch = jest
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response('upstream', { status }));

    expect((await failure()).context).toMatchObject({ status, outcomeUnknown: true });
  });

  it('flags a 200 with an empty, non-JSON or malformed body', async () => {
    for (const body of ['', '<html>gateway</html>', '[1]', '{"id":"1","channel_id":"2"}']) {
      global.fetch = jest
        .fn<typeof fetch>()
        .mockImplementation(async () => new Response(body, { status: 200 }));

      expect(isOutcomeUnknown(await failure())).toBe(true);
    }
  });

  it('flags a success body that never finishes arriving', async () => {
    const broken = new Response('{}', { status: 200 });
    jest.spyOn(broken, 'text').mockRejectedValue(new TypeError('terminated'));
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue(broken);

    expect(isOutcomeUnknown(await failure())).toBe(true);
  });

  it.each([400, 401, 404, 429])('does not flag an HTTP %i, a definite rejection', async status => {
    global.fetch = jest
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response('{"message":"no"}', { status }));

    expect(isOutcomeUnknown(await failure())).toBe(false);
  });

  it('keeps a 401 a 401, unflagged, when its body cannot be read', async () => {
    const broken = new Response('x', { status: 401 });
    jest.spyOn(broken, 'text').mockRejectedValue(new TypeError('terminated'));
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue(broken);

    const err = await failure();

    expect(err.message).toContain('HTTP 401');
    expect(isOutcomeUnknown(err)).toBe(false);
  });

  it('does not flag a refused redirect, because Discord answered', async () => {
    global.fetch = jest
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://x/' } }));

    const err = await failure();

    expect(err.message).toContain('redirected');
    expect(isOutcomeUnknown(err)).toBe(false);
  });

  it('does not flag a config error raised before anything is sent', async () => {
    process.env['DISCORD_WEBHOOK_URL'] = 'not a url';
    global.fetch = jest.fn<typeof fetch>();

    const err = await failure();

    expect(isOutcomeUnknown(err)).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('never leaks the token into the message or the cause', async () => {
    global.fetch = jest.fn<typeof fetch>().mockRejectedValue(new TypeError(`boom ${WEBHOOK_URL}`));

    const err = await failure();

    expect(JSON.stringify([err.message, err.context, String(err.cause)])).not.toContain(TOKEN);
  });
});
