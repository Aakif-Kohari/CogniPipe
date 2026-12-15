import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { IExecutionContext, NodeConfig } from '@cognipipe/types';
import { SendMessageNode } from '../src/SendMessageNode.js';

const ORIGINAL_ENV = process.env;
const ORIGINAL_FETCH = global.fetch;

describe('SendMessageNode operator allow-lists', () => {
  beforeEach(() => {
    process.env = {
      ...ORIGINAL_ENV,
      DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/123456789012345678/test-token',
    };
    delete process.env['COGNIPIPE_ALLOWED_ENV_VARS'];
    delete process.env['COGNIPIPE_ALLOWED_HOSTS'];
    global.fetch = jest.fn<typeof fetch>();
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    global.fetch = ORIGINAL_FETCH;
  });

  it.each([
    ['COGNIPIPE_ALLOWED_ENV_VARS', 'SOME_OTHER_VARIABLE'],
    ['COGNIPIPE_ALLOWED_HOSTS', 'example.com'],
  ])('sends nothing when %s does not cover the webhook', async (policy, value) => {
    process.env[policy] = value;

    await expect(
      new SendMessageNode().execute({ content: 'x' } as NodeConfig, {} as IExecutionContext),
    ).rejects.toMatchObject({ code: 'NODE_CONFIG_INVALID' });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
