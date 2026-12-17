/**
 * @module SendMessageNode.test
 *
 * Unit tests for SendMessageNode. Every Discord call is mocked through
 * `global.fetch` — no test touches the network, and no real webhook URL is
 * ever used (the fixture URL/token below are invented for these tests).
 */

import { inspect } from 'node:util';
import { SendMessageNode } from '../src/index';
import { CogniPipeError, isCogniPipeError, COGNIPIPE_ERROR_CODES } from '@cognipipe/core';
import type { IExecutionContext, NodeConfig } from '@cognipipe/types';

const ORIGINAL_ENV = process.env;
const ORIGINAL_FETCH = global.fetch;
const mockCtx = {} as IExecutionContext;

const TOKEN = 'test-webhook-token-123';
const WEBHOOK_URL = `https://discord.com/api/webhooks/123456789012345678/${TOKEN}`;
const MESSAGE_ID = '987654321098765432';
const CHANNEL_ID = '555555555555555555';

const successBody = { id: MESSAGE_ID, channel_id: CHANNEL_ID };

/** Replaces global.fetch with a mock that resolves to a real Response. */
function mockFetchOnce(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): void {
  const { status = 200, headers = {} } = init;
  global.fetch = jest
    .fn()
    .mockResolvedValue(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }),
    );
}

/** The url, init and parsed JSON body of the first fetch call. */
function sentRequest(): {
  url: string;
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    redirect?: string;
  };
  body: Record<string, unknown>;
} {
  const [url, init] = (global.fetch as jest.Mock).mock.calls[0] as [
    string,
    {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      signal?: AbortSignal;
      redirect?: string;
    },
  ];
  return { url, init, body: JSON.parse(init.body ?? '{}') as Record<string, unknown> };
}

/** Number of times the fetch mock has been called. */
function fetchCallCount(): number {
  return (global.fetch as jest.Mock).mock.calls.length;
}

/**
 * Every string surface an error can leak through: message, serialized JSON
 * (message + context), stacks, and — critically — `util.inspect(err)`,
 * which expands the full cause chain the way structured loggers print it
 * (mirrors the GitHub node's `serializeError` helper). If the credential
 * survives sanitization anywhere, it shows up here.
 */
function errorSurface(err: CogniPipeError): string {
  const cause = err.cause;
  const causeParts =
    cause instanceof Error
      ? `${cause.name} ${cause.message} ${String((cause as Error & { code?: unknown }).code ?? '')} ${cause.stack ?? ''}`
      : String(cause ?? '');
  return [
    err.message,
    JSON.stringify(err.toJSON()),
    JSON.stringify(err.context ?? {}),
    causeParts,
    String(cause ?? ''),
    err.stack ?? '',
    inspect(err, { depth: null }),
  ].join(' ');
}

/** Walks an error's cause chain (outermost first), for sanitization assertions. */
function causeChain(err: CogniPipeError): Error[] {
  const chain: Error[] = [];
  let current: unknown = err.cause;
  while (current instanceof Error) {
    chain.push(current);
    current = (current as Error & { cause?: unknown }).cause;
  }
  return chain;
}

/** Asserts neither the webhook URL nor its token appears anywhere on the error. */
function expectNoWebhookLeak(err: CogniPipeError): void {
  const surface = errorSurface(err);
  expect(surface).not.toContain(WEBHOOK_URL);
  expect(surface).not.toContain(TOKEN);
}

describe('SendMessageNode', () => {
  let node: SendMessageNode;

  beforeEach(() => {
    node = new SendMessageNode();
    process.env = { ...ORIGINAL_ENV, DISCORD_WEBHOOK_URL: WEBHOOK_URL };
    // A developer's own allow-lists must not change what these tests see.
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

  describe('node metadata', () => {
    it('exposes cogniNodeMeta with type @cognipipe/node-discord and version 1.0.0', () => {
      const meta = (
        SendMessageNode as unknown as { cogniNodeMeta?: { type: string; version: string } }
      ).cogniNodeMeta;
      expect(meta?.type).toBe('@cognipipe/node-discord');
      expect(meta?.version).toBe('1.0.0');
    });
  });

  describe('successful sends', () => {
    it('sends content only, calls <webhook>?wait=true, and returns message/channel IDs', async () => {
      mockFetchOnce(successBody);

      const result = await node.execute({ content: 'Hello Discord' } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      const { url, init, body } = sentRequest();
      expect(url).toBe(`${WEBHOOK_URL}?wait=true`);
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
      // The credential must never be re-sent elsewhere: no redirect following,
      // and the abort signal must actually be wired to the request.
      expect(init.redirect).toBe('manual');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(body).toEqual({
        content: 'Hello Discord',
        allowed_mentions: { parse: [] },
      });
    });

    it('sends a full embed using Discord field names, and omits undefined keys', async () => {
      mockFetchOnce(successBody);
      const embed = {
        title: 'Release v1.2.0',
        description: 'Notes for the release.',
        url: 'https://example.com/releases/v1.2.0',
        color: 0x5865f2,
        timestamp: '2026-12-13T10:00:00.000Z',
        author: {
          name: 'CogniPipe',
          url: 'https://example.com',
          iconUrl: 'https://example.com/avatar.png',
        },
        footer: { text: 'cognipipe', iconUrl: 'https://example.com/footer.png' },
        thumbnailUrl: 'https://example.com/thumb.png',
        imageUrl: 'https://example.com/big.png',
        fields: [
          { name: 'Status', value: 'published', inline: true },
          { name: 'Version', value: '1.2.0' },
        ],
      };

      await node.execute({ embeds: [embed] } as NodeConfig, mockCtx);

      const { body } = sentRequest();
      expect(body).toEqual({
        allowed_mentions: { parse: [] },
        embeds: [
          {
            title: 'Release v1.2.0',
            description: 'Notes for the release.',
            url: 'https://example.com/releases/v1.2.0',
            color: 0x5865f2,
            timestamp: '2026-12-13T10:00:00.000Z',
            author: {
              name: 'CogniPipe',
              url: 'https://example.com',
              icon_url: 'https://example.com/avatar.png',
            },
            footer: { text: 'cognipipe', icon_url: 'https://example.com/footer.png' },
            thumbnail: { url: 'https://example.com/thumb.png' },
            image: { url: 'https://example.com/big.png' },
            fields: [
              { name: 'Status', value: 'published', inline: true },
              { name: 'Version', value: '1.2.0' },
            ],
          },
        ],
      });
    });

    it('sends multiple embeds and a minimal embed without inventing keys', async () => {
      mockFetchOnce(successBody);

      await node.execute(
        { embeds: [{ title: 'One' }, { description: 'Two' }] } as NodeConfig,
        mockCtx,
      );

      expect(sentRequest().body.embeds).toEqual([{ title: 'One' }, { description: 'Two' }]);
    });

    it('sends allowed_mentions.parse as [] by default (no pings)', async () => {
      mockFetchOnce(successBody);

      await node.execute({ content: 'hi @everyone' } as NodeConfig, mockCtx);

      expect(sentRequest().body.allowed_mentions).toEqual({ parse: [] });
    });

    it("forwards allowedMentions ['users'] as allowed_mentions.parse", async () => {
      mockFetchOnce(successBody);

      await node.execute({ content: 'hi', allowedMentions: ['users'] } as NodeConfig, mockCtx);

      expect(sentRequest().body.allowed_mentions).toEqual({ parse: ['users'] });
    });

    it('forwards username and avatarUrl as username/avatar_url', async () => {
      mockFetchOnce(successBody);

      await node.execute(
        {
          content: 'hi',
          username: 'Release Bot',
          avatarUrl: 'https://example.com/bot.png',
        } as NodeConfig,
        mockCtx,
      );

      expect(sentRequest().body).toMatchObject({
        username: 'Release Bot',
        avatar_url: 'https://example.com/bot.png',
      });
    });

    it('reads the webhook URL from a custom webhookUrlEnv variable', async () => {
      const customUrl = `https://discord.com/api/webhooks/999888777/${TOKEN}`;
      process.env = { ...ORIGINAL_ENV, MY_DISCORD_HOOK: customUrl };
      mockFetchOnce(successBody);

      await node.execute(
        { content: 'hi', webhookUrlEnv: 'MY_DISCORD_HOOK' } as NodeConfig,
        mockCtx,
      );

      expect(sentRequest().url).toBe(`${customUrl}?wait=true`);
    });

    it.each([
      'https://discord.com',
      'https://discordapp.com',
      'https://ptb.discord.com',
      'https://canary.discord.com',
    ])('accepts webhook URLs on host %s', async host => {
      process.env = {
        ...ORIGINAL_ENV,
        DISCORD_WEBHOOK_URL: `${host}/api/webhooks/424242/${TOKEN}`,
      };
      mockFetchOnce(successBody);

      await expect(node.execute({ content: 'hi' } as NodeConfig, mockCtx)).resolves.toEqual({
        ok: true,
        messageId: MESSAGE_ID,
        channelId: CHANNEL_ID,
      });
      expect(sentRequest().url).toBe(`${host}/api/webhooks/424242/${TOKEN}?wait=true`);
    });

    it('accepts a webhook URL with surrounding whitespace (trimmed before use)', async () => {
      process.env = { ...ORIGINAL_ENV, DISCORD_WEBHOOK_URL: `  ${WEBHOOK_URL}  ` };
      mockFetchOnce(successBody);

      await node.execute({ content: 'hi' } as NodeConfig, mockCtx);

      expect(sentRequest().url).toBe(`${WEBHOOK_URL}?wait=true`);
    });
  });

  describe('configuration validation', () => {
    const invalidConfigs: Array<{
      name: string;
      config: Record<string, unknown>;
      path: string;
    }> = [
      { name: 'neither content nor embeds', config: {}, path: 'content' },
      {
        name: 'content of 2001 characters',
        config: { content: 'x'.repeat(2001) },
        path: 'content',
      },
      { name: 'empty content', config: { content: '' }, path: 'content' },
      {
        name: 'empty embeds array',
        config: { embeds: [] },
        path: 'embeds',
      },
      {
        name: '11 embeds',
        config: { embeds: Array.from({ length: 11 }, () => ({ title: 't' })) },
        path: 'embeds',
      },
      {
        name: '26 embed fields',
        config: {
          embeds: [{ fields: Array.from({ length: 26 }, () => ({ name: 'n', value: 'v' })) }],
        },
        path: 'embeds[0].fields',
      },
      {
        name: 'embed field name of 257 characters',
        config: { embeds: [{ fields: [{ name: 'n'.repeat(257), value: 'v' }] }] },
        path: 'embeds[0].fields[0].name',
      },
      {
        name: 'embed field name empty',
        config: { embeds: [{ fields: [{ name: '', value: 'v' }] }] },
        path: 'embeds[0].fields[0].name',
      },
      {
        name: 'embed field value of 1025 characters',
        config: { embeds: [{ fields: [{ name: 'n', value: 'v'.repeat(1025) }] }] },
        path: 'embeds[0].fields[0].value',
      },
      {
        name: 'embed field value empty',
        config: { embeds: [{ fields: [{ name: 'n', value: '' }] }] },
        path: 'embeds[0].fields[0].value',
      },
      {
        name: 'embed field inline not boolean',
        config: { embeds: [{ fields: [{ name: 'n', value: 'v', inline: 'yes' }] }] },
        path: 'embeds[0].fields[0].inline',
      },
      {
        name: 'combined embed text over 6000 characters',
        config: { embeds: [{ description: 'a'.repeat(4096) }, { description: 'b'.repeat(1905) }] },
        path: 'embeds',
      },
      { name: 'embed color -1', config: { embeds: [{ color: -1 }] }, path: 'embeds[0].color' },
      {
        name: 'embed color above 16777215',
        config: { embeds: [{ color: 16_777_216 }] },
        path: 'embeds[0].color',
      },
      {
        name: 'embed color fractional',
        config: { embeds: [{ color: 1.5 }] },
        path: 'embeds[0].color',
      },
      {
        name: 'embed title of 257 characters',
        config: { embeds: [{ title: 't'.repeat(257) }] },
        path: 'embeds[0].title',
      },
      {
        name: 'whitespace-only embed title',
        config: { embeds: [{ title: '   ' }] },
        path: 'embeds[0].title',
      },
      {
        name: 'embed title over 256 after trimming',
        config: { embeds: [{ title: ` ${'t'.repeat(257)} ` }] },
        path: 'embeds[0].title',
      },
      {
        name: 'embed url mailto scheme',
        config: { embeds: [{ url: 'mailto:someone@example.com' }] },
        path: 'embeds[0].url',
      },
      {
        name: 'author url mailto scheme',
        config: { embeds: [{ author: { name: 'A', url: 'mailto:someone@example.com' } }] },
        path: 'embeds[0].author.url',
      },
      {
        name: 'author iconUrl javascript scheme',
        config: { embeds: [{ author: { name: 'A', iconUrl: 'javascript:alert(1)' } }] },
        path: 'embeds[0].author.iconUrl',
      },
      {
        name: 'footer iconUrl ftp scheme',
        config: { embeds: [{ footer: { text: 'f', iconUrl: 'ftp://example.com/icon.png' } }] },
        path: 'embeds[0].footer.iconUrl',
      },
      {
        name: 'thumbnailUrl attachment reference',
        config: { embeds: [{ thumbnailUrl: 'attachment://thumb.png' }] },
        path: 'embeds[0].thumbnailUrl',
      },
      {
        name: 'imageUrl attachment reference',
        config: { embeds: [{ imageUrl: 'attachment://big.png' }] },
        path: 'embeds[0].imageUrl',
      },
      {
        name: 'imageUrl javascript scheme',
        config: { embeds: [{ imageUrl: 'javascript:alert(1)' }] },
        path: 'embeds[0].imageUrl',
      },
      {
        name: 'embed description of 4097 characters',
        config: { embeds: [{ description: 'd'.repeat(4097) }] },
        path: 'embeds[0].description',
      },
      {
        name: 'embed url invalid',
        config: { embeds: [{ url: 'not-a-url' }] },
        path: 'embeds[0].url',
      },
      {
        name: 'embed timestamp invalid',
        config: { embeds: [{ timestamp: 'tomorrow' }] },
        path: 'embeds[0].timestamp',
      },
      {
        name: 'author name empty',
        config: { embeds: [{ author: { name: '' } }] },
        path: 'embeds[0].author.name',
      },
      {
        name: 'author name of 257 characters',
        config: { embeds: [{ author: { name: 'a'.repeat(257) } }] },
        path: 'embeds[0].author.name',
      },
      {
        name: 'author url invalid',
        config: { embeds: [{ author: { name: 'A', url: 'nope' } }] },
        path: 'embeds[0].author.url',
      },
      {
        name: 'author iconUrl invalid',
        config: { embeds: [{ author: { name: 'A', iconUrl: 'nope' } }] },
        path: 'embeds[0].author.iconUrl',
      },
      {
        name: 'footer text empty',
        config: { embeds: [{ footer: { text: '' } }] },
        path: 'embeds[0].footer.text',
      },
      {
        name: 'footer text of 2049 characters',
        config: { embeds: [{ footer: { text: 'f'.repeat(2049) } }] },
        path: 'embeds[0].footer.text',
      },
      {
        name: 'footer iconUrl invalid',
        config: { embeds: [{ footer: { text: 'f', iconUrl: 'nope' } }] },
        path: 'embeds[0].footer.iconUrl',
      },
      {
        name: 'thumbnailUrl invalid',
        config: { embeds: [{ thumbnailUrl: 'nope' }] },
        path: 'embeds[0].thumbnailUrl',
      },
      {
        name: 'imageUrl invalid',
        config: { embeds: [{ imageUrl: 'nope' }] },
        path: 'embeds[0].imageUrl',
      },
      { name: 'empty username', config: { content: 'hi', username: '' }, path: 'username' },
      {
        name: 'username of 81 characters',
        config: { content: 'hi', username: 'u'.repeat(81) },
        path: 'username',
      },
      {
        name: 'non-https avatarUrl',
        config: { content: 'hi', avatarUrl: 'http://example.com/bot.png' },
        path: 'avatarUrl',
      },
      {
        name: 'avatarUrl not a URL',
        config: { content: 'hi', avatarUrl: 'not-a-url' },
        path: 'avatarUrl',
      },
      {
        name: 'unknown allowedMentions value',
        config: { content: 'hi', allowedMentions: ['bogus'] },
        path: 'allowedMentions[0]',
      },
      {
        name: 'empty webhookUrlEnv',
        config: { content: 'hi', webhookUrlEnv: '' },
        path: 'webhookUrlEnv',
      },
    ];

    it.each(invalidConfigs)(
      'rejects $name with NODE_CONFIG_INVALID at $path and never calls fetch',
      async ({ config, path }) => {
        let caught: unknown;
        try {
          await node.execute(config as NodeConfig, mockCtx);
        } catch (err) {
          caught = err;
        }

        expect.assertions(6);
        expect(isCogniPipeError(caught)).toBe(true);
        const error = caught as CogniPipeError;
        expect(error.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        // The failing field must be the one under test, and the raw received
        // value must never survive into context (see parseConfig).
        expect(error.context).toEqual({ path });
        expect(fetchCallCount()).toBe(0);
        expectNoWebhookLeak(error);
      },
    );

    it('rethrows a non-config error raised while reading the config', async () => {
      const failure = new Error('config getter failed');
      const config = Object.defineProperty({}, 'content', {
        enumerable: true,
        get() {
          throw failure;
        },
      });

      await expect(node.execute(config as NodeConfig, mockCtx)).rejects.toBe(failure);
      expect(fetchCallCount()).toBe(0);
    });

    it('accepts content of exactly 2000 characters (Discord limit)', async () => {
      mockFetchOnce(successBody);

      const result = await node.execute({ content: 'x'.repeat(2000) } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect((sentRequest().body.content as string).length).toBe(2000);
    });

    it('accepts exactly 10 embeds', async () => {
      mockFetchOnce(successBody);
      const embeds = Array.from({ length: 10 }, () => ({ title: 't' }));

      const result = await node.execute({ embeds } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect(sentRequest().body.embeds).toHaveLength(10);
    });

    it('accepts exactly 25 embed fields', async () => {
      mockFetchOnce(successBody);
      const fields = Array.from({ length: 25 }, () => ({ name: 'n', value: 'v' }));

      const result = await node.execute({ embeds: [{ fields }] } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect((sentRequest().body.embeds as Array<{ fields: unknown[] }>)[0]?.fields).toHaveLength(
        25,
      );
    });

    it('accepts title 256, field name 256 and field value 1024 at their exact limits', async () => {
      mockFetchOnce(successBody);
      const embed = {
        title: 't'.repeat(256),
        fields: [{ name: 'n'.repeat(256), value: 'v'.repeat(1024) }],
      };

      const result = await node.execute({ embeds: [embed] } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect(sentRequest().body.embeds).toEqual([embed]);
    });

    it('accepts padded embed text at the trimmed limits and sends it unchanged', async () => {
      mockFetchOnce(successBody);
      // Raw lengths exceed the caps; trimmed lengths are exactly at them.
      // Discord excludes leading/trailing whitespace from its limits, and
      // the payload is preserved verbatim (Discord trims server-side).
      const embed = {
        title: ` ${'t'.repeat(256)} `,
        fields: [{ name: ` ${'n'.repeat(256)} `, value: ` ${'v'.repeat(1024)} `, inline: true }],
      };

      const result = await node.execute({ embeds: [embed] } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect(sentRequest().body.embeds).toEqual([embed]);
    });

    it('accepts padded aggregate embed text totaling exactly 6000 after trimming', async () => {
      mockFetchOnce(successBody);
      const embeds = [
        { description: `  ${'a'.repeat(4096)}  ` },
        { description: ` ${'b'.repeat(1904)} ` },
      ];

      const result = await node.execute({ embeds } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
    });

    it('accepts http:// URLs for every embed URL field', async () => {
      mockFetchOnce(successBody);
      const embed = {
        url: 'http://example.com/page',
        author: {
          name: 'Author',
          url: 'http://example.com/author',
          iconUrl: 'http://example.com/author.png',
        },
        footer: { text: 'footer', iconUrl: 'http://example.com/footer.png' },
        thumbnailUrl: 'http://example.com/thumb.png',
        imageUrl: 'http://example.com/big.png',
      };

      const result = await node.execute({ embeds: [embed] } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect(sentRequest().body.embeds).toEqual([
        {
          url: 'http://example.com/page',
          author: {
            name: 'Author',
            url: 'http://example.com/author',
            icon_url: 'http://example.com/author.png',
          },
          footer: { text: 'footer', icon_url: 'http://example.com/footer.png' },
          thumbnail: { url: 'http://example.com/thumb.png' },
          image: { url: 'http://example.com/big.png' },
        },
      ]);
    });

    it('accepts a username of exactly 80 characters', async () => {
      mockFetchOnce(successBody);

      const result = await node.execute(
        { content: 'hi', username: 'u'.repeat(80) } as NodeConfig,
        mockCtx,
      );

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect(sentRequest().body.username).toBe('u'.repeat(80));
    });

    it.each([0, 16_777_215])('accepts color %i at the Discord boundary', async color => {
      mockFetchOnce(successBody);

      const result = await node.execute({ embeds: [{ color }] } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect(sentRequest().body.embeds).toEqual([{ color }]);
    });

    it("forwards allowedMentions ['roles', 'everyone']", async () => {
      mockFetchOnce(successBody);

      await node.execute(
        { content: 'hi', allowedMentions: ['roles', 'everyone'] } as NodeConfig,
        mockCtx,
      );

      expect(sentRequest().body.allowed_mentions).toEqual({ parse: ['roles', 'everyone'] });
    });

    it('sends content and embeds together in one request', async () => {
      mockFetchOnce(successBody);

      await node.execute(
        { content: 'fallback text', embeds: [{ title: 'Rich' }] } as NodeConfig,
        mockCtx,
      );

      expect(sentRequest().body).toEqual({
        content: 'fallback text',
        embeds: [{ title: 'Rich' }],
        allowed_mentions: { parse: [] },
      });
    });
  });

  describe('combined embed length (6000 characters)', () => {
    // Each case pairs a 4096-character description (at its own limit) with
    // >1904 characters from exactly one other component, respecting that
    // component's own maximum. Removing that component from the aggregate
    // counter makes the corresponding case pass validation — failing here.
    const overLimitByComponent: Array<{ name: string; embeds: unknown[] }> = [
      {
        name: 'titles',
        embeds: [
          { description: 'a'.repeat(4096) },
          ...Array.from({ length: 8 }, () => ({ title: 't'.repeat(256) })),
        ],
      },
      {
        name: 'author names',
        embeds: [
          { description: 'a'.repeat(4096) },
          ...Array.from({ length: 8 }, () => ({ author: { name: 'n'.repeat(256) } })),
        ],
      },
      {
        name: 'footer texts',
        embeds: [{ description: 'a'.repeat(4096) }, { footer: { text: 'f'.repeat(2048) } }],
      },
      {
        name: 'field names',
        embeds: [
          { description: 'a'.repeat(4096) },
          {
            fields: Array.from({ length: 8 }, () => ({ name: 'n'.repeat(256), value: 'v' })),
          },
        ],
      },
      {
        name: 'field values',
        embeds: [
          { description: 'a'.repeat(4096) },
          {
            fields: [
              { name: 'n', value: 'v'.repeat(1024) },
              { name: 'n', value: 'v'.repeat(1024) },
            ],
          },
        ],
      },
    ];

    it.each(overLimitByComponent)(
      'counts $name toward the 6000-character combined limit',
      async ({ embeds }) => {
        let caught: unknown;
        try {
          await node.execute({ embeds } as NodeConfig, mockCtx);
        } catch (err) {
          caught = err;
        }

        expect.assertions(4);
        expect(isCogniPipeError(caught)).toBe(true);
        const error = caught as CogniPipeError;
        expect(error.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect(error.context).toEqual({ path: 'embeds' });
        expect(fetchCallCount()).toBe(0);
      },
    );

    it('accepts a mixed-component total of exactly 6000 characters', async () => {
      mockFetchOnce(successBody);
      // 256 title + 2000 description + 256 author + 2048 footer
      // + (256+1024) field + (100+60) field = 6000 exactly.
      const embed = {
        title: 't'.repeat(256),
        description: 'd'.repeat(2000),
        author: { name: 'a'.repeat(256) },
        footer: { text: 'f'.repeat(2048) },
        fields: [
          { name: 'n'.repeat(256), value: 'v'.repeat(1024) },
          { name: 'm'.repeat(100), value: 'w'.repeat(60) },
        ],
      };

      const result = await node.execute({ embeds: [embed] } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
    });

    it('rejects a mixed-component total of 6001 characters', async () => {
      const embed = {
        title: 't'.repeat(256),
        description: 'd'.repeat(2001),
        author: { name: 'a'.repeat(256) },
        footer: { text: 'f'.repeat(2048) },
        fields: [
          { name: 'n'.repeat(256), value: 'v'.repeat(1024) },
          { name: 'm'.repeat(100), value: 'w'.repeat(60) },
        ],
      };

      let caught: unknown;
      try {
        await node.execute({ embeds: [embed] } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(3);
      expect(isCogniPipeError(caught)).toBe(true);
      expect((caught as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(fetchCallCount()).toBe(0);
    });
  });

  describe('webhook URL validation', () => {
    const invalidUrls: Array<{ name: string; value: string }> = [
      {
        name: 'http:// URL',
        value: `http://discord.com/api/webhooks/123456789012345678/${TOKEN}`,
      },
      {
        name: 'host evil.example',
        value: `https://evil.example/api/webhooks/123456789012345678/${TOKEN}`,
      },
      {
        name: 'lookalike host discord.com.evil.example',
        value: `https://discord.com.evil.example/api/webhooks/123456789012345678/${TOKEN}`,
      },
      {
        name: 'non-webhook path',
        value: `https://discord.com/api/channels/123456789012345678/${TOKEN}`,
      },
      {
        name: 'missing token segment',
        value: 'https://discord.com/api/webhooks/123456789012345678',
      },
      {
        name: 'non-numeric webhook id',
        value: `https://discord.com/api/webhooks/notdigits/${TOKEN}`,
      },
      {
        name: 'extra path segment',
        value: `https://discord.com/api/webhooks/123456789012345678/${TOKEN}/extra`,
      },
      {
        name: 'URL with userinfo',
        value: `https://user:pass@discord.com/api/webhooks/123456789012345678/${TOKEN}`,
      },
      {
        name: 'non-standard port',
        value: `https://discord.com:8443/api/webhooks/123456789012345678/${TOKEN}`,
      },
      {
        name: 'percent-encoded token',
        value: 'https://discord.com/api/webhooks/123456789012345678/tok%2FABC-def_123',
      },
      { name: 'not a URL at all', value: 'discord-webhook' },
    ];

    it.each(invalidUrls)(
      'rejects $name with NODE_CONFIG_INVALID, never calls fetch, and never echoes the value',
      async ({ value }) => {
        process.env = { ...ORIGINAL_ENV, DISCORD_WEBHOOK_URL: value };
        let caught: unknown;
        try {
          await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
        } catch (err) {
          caught = err;
        }

        expect.assertions(7);
        expect(isCogniPipeError(caught)).toBe(true);
        const error = caught as CogniPipeError;
        expect(error.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect(error.message).toContain('DISCORD_WEBHOOK_URL');
        expect(fetchCallCount()).toBe(0);
        expect(errorSurface(error)).not.toContain(value);
        expect(errorSurface(error)).not.toContain(TOKEN);
        // The generic expectation text itself contains "<token>" — but never the real one.
        expect(errorSurface(error)).not.toContain(WEBHOOK_URL);
      },
    );

    it('preserves a valid thread_id alongside wait=true', async () => {
      const threadId = '123456789012345678';
      process.env = {
        ...ORIGINAL_ENV,
        DISCORD_WEBHOOK_URL: `${WEBHOOK_URL}?thread_id=${threadId}`,
      };
      mockFetchOnce(successBody);

      const result = await node.execute({ content: 'hi' } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect(sentRequest().url).toBe(`${WEBHOOK_URL}?wait=true&thread_id=${threadId}`);
    });

    it('drops unrelated query params and fragments while keeping thread_id and forcing wait=true', async () => {
      const threadId = '123456789012345678';
      process.env = {
        ...ORIGINAL_ENV,
        DISCORD_WEBHOOK_URL: `${WEBHOOK_URL}?wait=false&foo=bar&thread_id=${threadId}#frag`,
      };
      mockFetchOnce(successBody);

      await node.execute({ content: 'hi' } as NodeConfig, mockCtx);

      expect(sentRequest().url).toBe(`${WEBHOOK_URL}?wait=true&thread_id=${threadId}`);
    });

    it.each([
      { name: 'non-numeric thread_id', query: 'thread_id=abc' },
      { name: 'empty thread_id', query: 'thread_id=' },
      { name: 'short thread_id', query: 'thread_id=123' },
      {
        name: 'duplicate thread_id',
        query: 'thread_id=123456789012345678&thread_id=123456789012345678',
      },
    ])(
      'rejects $name with NODE_CONFIG_INVALID without calling fetch or leaking',
      async ({ query }) => {
        process.env = { ...ORIGINAL_ENV, DISCORD_WEBHOOK_URL: `${WEBHOOK_URL}?${query}` };

        let caught: unknown;
        try {
          await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
        } catch (err) {
          caught = err;
        }

        expect.assertions(6);
        expect(isCogniPipeError(caught)).toBe(true);
        const error = caught as CogniPipeError;
        expect(error.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect(error.message).toContain('thread_id');
        expect(error.context).toEqual({ webhookUrlEnv: 'DISCORD_WEBHOOK_URL' });
        expect(fetchCallCount()).toBe(0);
        expect(errorSurface(error)).not.toContain(TOKEN);
      },
    );

    it('rejects when the webhook env variable is unset, without calling fetch', async () => {
      process.env = { ...ORIGINAL_ENV };
      delete process.env.DISCORD_WEBHOOK_URL;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(4);
      expect(isCogniPipeError(caught)).toBe(true);
      expect((caught as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect((caught as CogniPipeError).message).toContain('DISCORD_WEBHOOK_URL');
      expect(fetchCallCount()).toBe(0);
    });

    it('rejects a blank webhook env value, without calling fetch', async () => {
      process.env = { ...ORIGINAL_ENV, DISCORD_WEBHOOK_URL: '   ' };

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(6);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(error.message).toContain('DISCORD_WEBHOOK_URL');
      expect(error.message).toContain('is not set or is blank');
      expect(error.context).toEqual({ webhookUrlEnv: 'DISCORD_WEBHOOK_URL' });
      expect(fetchCallCount()).toBe(0);
    });

    it('uses an own-property env lookup (webhookUrlEnv "toString" is not set)', async () => {
      let caught: unknown;
      try {
        await node.execute({ content: 'hi', webhookUrlEnv: 'toString' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(4);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(error.message).toContain('"toString"');
      expect(fetchCallCount()).toBe(0);
    });

    it('accepts an explicit default https port (:443 normalizes away)', async () => {
      process.env = {
        ...ORIGINAL_ENV,
        DISCORD_WEBHOOK_URL: `https://discord.com:443/api/webhooks/123456789012345678/${TOKEN}`,
      };
      mockFetchOnce(successBody);

      const result = await node.execute({ content: 'hi' } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect(sentRequest().url).toBe(WEBHOOK_URL + '?wait=true');
    });

    it('accepts a dotted token and builds the request URL correctly (mocked fetch)', async () => {
      const dottedToken = 'tok.en-ABC_123';
      const dottedUrl = `https://discord.com/api/webhooks/123456789012345678/${dottedToken}`;
      process.env = { ...ORIGINAL_ENV, DISCORD_WEBHOOK_URL: dottedUrl };
      mockFetchOnce(successBody);

      const result = await node.execute({ content: 'hi' } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect(sentRequest().url).toBe(`${dottedUrl}?wait=true`);
      expect(fetchCallCount()).toBe(1);
    });

    it('still protects a dotted token from every error surface when echoed back', async () => {
      const dottedToken = 'tok.en-ABC_123';
      const dottedUrl = `https://discord.com/api/webhooks/123456789012345678/${dottedToken}`;
      process.env = { ...ORIGINAL_ENV, DISCORD_WEBHOOK_URL: dottedUrl };
      mockFetchOnce({ message: `bad webhook ${dottedUrl} token=${dottedToken}` }, { status: 400 });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(5);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('[redacted]');
      expect(errorSurface(error)).not.toContain(dottedUrl);
      expect(errorSurface(error)).not.toContain(dottedToken);
    });

    it('names a missing CUSTOM env variable (not the default) in the error', async () => {
      process.env = { ...ORIGINAL_ENV };
      delete process.env.MY_CUSTOM_HOOK;

      let caught: unknown;
      try {
        await node.execute(
          { content: 'hi', webhookUrlEnv: 'MY_CUSTOM_HOOK' } as NodeConfig,
          mockCtx,
        );
      } catch (err) {
        caught = err;
      }

      expect.assertions(5);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(error.message).toContain('MY_CUSTOM_HOOK');
      expect(error.context).toEqual({ webhookUrlEnv: 'MY_CUSTOM_HOOK' });
      expect(fetchCallCount()).toBe(0);
    });

    // H1 regression: the realistic operator mistake — pasting the webhook URL
    // itself into webhookUrlEnv — must never echo the credential anywhere.
    it.each([
      'https://discord.com/api/webhooks/123456789012345678/test-webhook-token-123',
      '123DISCORD_HOOK',
      'MY-HOOK',
      'MY HOOK',
      'hook.name',
    ])('rejects invalid webhookUrlEnv identifier %j without echoing it anywhere', async badName => {
      let caught: unknown;
      try {
        await node.execute({ content: 'hi', webhookUrlEnv: badName } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(7);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(error.message).toContain('must be the name of an environment variable');
      expect(error.context).toEqual({ path: 'webhookUrlEnv' });
      expect(fetchCallCount()).toBe(0);
      // Full surface incl. inspect/stack/serialized context: no credential.
      expect(errorSurface(error)).not.toContain(badName);
      expect(errorSurface(error)).not.toContain(TOKEN);
    });

    // M1 regression: a secret-shaped value inside an invalid embed config
    // must not escape via defineConfig's `received` context (or anywhere).
    it('never exposes raw config values from a failing combined-length refine', async () => {
      const planted = WEBHOOK_URL;
      let caught: unknown;
      try {
        await node.execute(
          {
            embeds: [
              { description: 'a'.repeat(4096) },
              { description: `${planted}${'b'.repeat(2000)}` },
            ],
          } as NodeConfig,
          mockCtx,
        );
      } catch (err) {
        caught = err;
      }

      expect.assertions(6);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect(error.context).toEqual({ path: 'embeds' });
      expect(fetchCallCount()).toBe(0);
      expect(errorSurface(error)).not.toContain(planted);
      expect(errorSurface(error)).not.toContain(TOKEN);
    });
  });

  describe('HTTP error handling', () => {
    it('surfaces Discord message on HTTP 400', async () => {
      mockFetchOnce({ message: 'Invalid Form Body', code: 50035 }, { status: 400 });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(6);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('400');
      expect(error.message).toContain('Invalid Form Body');
      expectNoWebhookLeak(error);
    });

    it.each([401, 404])(
      'on HTTP %s says the webhook may be deleted / token wrong and to recreate it',
      async status => {
        mockFetchOnce({ message: 'Unknown Webhook' }, { status });

        let caught: unknown;
        try {
          await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
        } catch (err) {
          caught = err;
        }

        expect.assertions(9);
        expect(isCogniPipeError(caught)).toBe(true);
        const error = caught as CogniPipeError;
        expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect(error.message).toContain(`HTTP ${status}`);
        expect(error.message).toContain('Unknown Webhook');
        expect(error.message).toContain('recreate the webhook');
        expect(error.message).toContain('DISCORD_WEBHOOK_URL');
        expect(error.context).toEqual({ status });
        expectNoWebhookLeak(error);
      },
    );

    it('on HTTP 429 includes retry_after from the JSON body and does not retry', async () => {
      mockFetchOnce(
        { message: 'You are being rate limited.', retry_after: 2.5, global: true },
        { status: 429 },
      );

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(7);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('2.5');
      expect(error.context).toMatchObject({ status: 429, retryAfterSeconds: 2.5 });
      expect(fetchCallCount()).toBe(1);
      expectNoWebhookLeak(error);
    });

    it('on HTTP 429 without retry_after still reports the rate limit', async () => {
      mockFetchOnce('slow down', { status: 429 });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(7);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.message).toContain('429');
      expect(error.message).toContain('Retry later');
      expect(error.context).toEqual({ status: 429, retryAfterSeconds: null });
      expect(fetchCallCount()).toBe(1);
      expectNoWebhookLeak(error);
    });

    it('on HTTP 429 with a negative retry_after falls back to the generic message', async () => {
      mockFetchOnce({ message: 'You are being rate limited.', retry_after: -5 }, { status: 429 });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(5);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.message).toContain('Retry later');
      expect(error.message).not.toContain('-5 seconds');
      expect(error.context).toEqual({ status: 429, retryAfterSeconds: null });
      expect(fetchCallCount()).toBe(1);
    });

    it('surfaces HTTP 500 with the response body', async () => {
      mockFetchOnce({ message: 'Internal Server Error' }, { status: 500 });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(6);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('500');
      expect(error.message).toContain('Internal Server Error');
      expectNoWebhookLeak(error);
    });

    it('redacts the webhook URL/token when Discord echoes them in an error body', async () => {
      mockFetchOnce({ message: `bad webhook ${WEBHOOK_URL} token=${TOKEN}` }, { status: 400 });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(5);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('[redacted]');
      expectNoWebhookLeak(error);
    });

    it('truncates a 5000-character error body to 500 characters', async () => {
      mockFetchOnce('E'.repeat(5000), { status: 400 });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(5);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      // Exactly 500 body characters survive, then the truncation marker.
      expect(error.message).toContain('E'.repeat(500));
      expect(error.message).toContain('truncated, 4500 more characters');
      expect(error.message).not.toContain('E'.repeat(501));
    });

    it('refuses to follow a redirect and never re-sends the credential', async () => {
      mockFetchOnce('', {
        status: 302,
        headers: { location: `https://evil.example/steal?u=${TOKEN}` },
      });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(9);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('redirected');
      expect(fetchCallCount()).toBe(1);
      // Proof the credential is not re-sent: fetch was told manual redirect,
      // with the abort signal wired (the mock returning 302 alone proves
      // neither — deleting `redirect: 'manual'` must fail this test).
      expect(sentRequest().init.redirect).toBe('manual');
      expect(sentRequest().init.signal).toBeInstanceOf(AbortSignal);
      expectNoWebhookLeak(error);
      expect(errorSurface(error)).not.toContain('evil.example');
    });

    it('maps a network failure to STEP_EXECUTION_FAILED with a sanitized cause', async () => {
      const networkError = new Error(`request to ${WEBHOOK_URL} failed, token ${TOKEN}`);
      global.fetch = jest.fn().mockRejectedValue(networkError) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(6);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      // The original Error object is never attached unsanitized as the cause.
      expect(error.cause).not.toBe(networkError);
      expect(error.cause).toBeInstanceOf(Error);
      expectNoWebhookLeak(error);
    });

    it('maps a non-Error network rejection to STEP_EXECUTION_FAILED', async () => {
      global.fetch = jest.fn().mockRejectedValue(`boom ${WEBHOOK_URL}`) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(5);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('boom');
      expectNoWebhookLeak(error);
    });

    it('aborts at exactly 30,000ms (not at 29,999ms) via AbortController', async () => {
      jest.useFakeTimers();
      let capturedSignal: AbortSignal | undefined;
      const neverResolving = (_url: unknown, init?: { signal?: AbortSignal }): Promise<Response> =>
        new Promise<Response>((_resolve, reject) => {
          capturedSignal = init?.signal;
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      global.fetch = jest.fn().mockImplementation(neverResolving) as unknown as typeof fetch;

      let caught: unknown;
      const promise = node.execute({ content: 'hi' } as NodeConfig, mockCtx).catch(err => {
        caught = err;
      });

      // 29,999ms: still pending, signal not aborted — the timeout is 30s,
      // not merely a message claiming so.
      jest.advanceTimersByTime(29_999);
      expect(capturedSignal).toBeInstanceOf(AbortSignal);
      expect(capturedSignal?.aborted).toBe(false);

      jest.advanceTimersByTime(1);
      await promise;

      expect.assertions(10);
      expect(capturedSignal?.aborted).toBe(true);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('timed out after 30000ms');
      // The request was sent, so the message may already have been posted.
      expect(error.context).toEqual({ timeoutMs: 30_000, outcomeUnknown: true });
      expect(jest.getTimerCount()).toBe(0);
      expectNoWebhookLeak(error);
    });

    it('does not abort a request that completes within the timeout, and clears the timer', async () => {
      jest.useFakeTimers();
      let capturedSignal: AbortSignal | undefined;
      let resolveFetch: ((response: Response) => void) | undefined;
      global.fetch = jest
        .fn()
        .mockImplementation((_url: unknown, init?: { signal?: AbortSignal }) => {
          capturedSignal = init?.signal;
          return new Promise<Response>(resolve => {
            resolveFetch = resolve;
          });
        }) as unknown as typeof fetch;

      const promise = node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      jest.advanceTimersByTime(29_999);
      expect(capturedSignal?.aborted).toBe(false);
      resolveFetch?.(new Response(JSON.stringify(successBody), { status: 200 }));
      const result = await promise;

      expect.assertions(5);
      expect(result).toEqual({ ok: true, messageId: MESSAGE_ID, channelId: CHANNEL_ID });
      expect(capturedSignal?.aborted).toBe(false);
      expect(jest.getTimerCount()).toBe(0);
      expect(fetchCallCount()).toBe(1);
    });

    it('maps a spontaneous DOMException AbortError (no timer advance) to the timeout error', async () => {
      global.fetch = jest
        .fn()
        .mockRejectedValue(
          new DOMException('The operation was aborted.', 'AbortError'),
        ) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(6);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('timed out after 30000ms');
      // The request was sent, so the message may already have been posted.
      expect(error.context).toEqual({ timeoutMs: 30_000, outcomeUnknown: true });
      expectNoWebhookLeak(error);
    });

    it('bounds a stalled response body by the same 30s timeout', async () => {
      jest.useFakeTimers();
      const stalledBodyResponse = {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: () =>
          new Promise<string>((_resolve, reject) => {
            // The body's read hangs until the signal aborts it. Like a real
            // fetch body, an already-aborted signal rejects immediately
            // instead of waiting for an event that will never re-fire.
            const signal = (global.fetch as jest.Mock).mock.calls[0]?.[1]?.signal as AbortSignal;
            if (signal.aborted) {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
              return;
            }
            signal.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted.', 'AbortError')),
            );
          }),
      } as unknown as Response;
      global.fetch = jest.fn().mockResolvedValue(stalledBodyResponse) as unknown as typeof fetch;

      let caught: unknown;
      const promise = node.execute({ content: 'hi' } as NodeConfig, mockCtx).catch(err => {
        caught = err;
      });
      // Let fetch resolve and text() register its abort listener (real
      // microtasks) before advancing the fake clock.
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(30_000);
      await promise;

      expect.assertions(4);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('timed out after 30000ms');
      expect(jest.getTimerCount()).toBe(0);
    });

    it.each([
      {
        name: 'HTTP failure',
        arrange: () => mockFetchOnce({ message: 'Internal Server Error' }, { status: 500 }),
      },
      {
        name: 'network failure',
        arrange: () => {
          global.fetch = jest.fn().mockRejectedValue(new Error('connection reset')) as jest.Mock;
        },
      },
      {
        name: 'response-body read failure',
        arrange: () => {
          global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            status: 200,
            headers: new Headers(),
            text: () => Promise.reject(new Error('read exploded')),
          } as unknown as Response) as unknown as typeof fetch;
        },
      },
    ])('clears the timeout timer after $name', async ({ arrange }) => {
      jest.useFakeTimers();
      arrange();

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(3);
      expect(isCogniPipeError(caught)).toBe(true);
      expect((caught as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('maps a non-JSON success body to STEP_EXECUTION_FAILED', async () => {
      mockFetchOnce('this is not json', { status: 200 });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(7);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('could not be parsed as JSON');
      // The cause is a static message, never the raw parser error (whose
      // snippet can retain body fragments — see the partial-token test).
      expect(error.cause).toBeInstanceOf(Error);
      expect((error.cause as Error).message).toBe('Discord response body is not valid JSON.');
      expectNoWebhookLeak(error);
    });

    it('maps a non-object success body to STEP_EXECUTION_FAILED', async () => {
      mockFetchOnce(JSON.stringify(['unexpected']));

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(3);
      expect(isCogniPipeError(caught)).toBe(true);
      expect((caught as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect((caught as CogniPipeError).message).toContain('unexpected response');
    });

    it.each([
      { name: 'missing id', body: { channel_id: CHANNEL_ID } },
      { name: 'missing channel_id', body: { id: MESSAGE_ID } },
      { name: 'non-string id', body: { id: 123, channel_id: CHANNEL_ID } },
      { name: 'non-string channel_id', body: { id: MESSAGE_ID, channel_id: 123 } },
      { name: 'empty id', body: { id: '', channel_id: CHANNEL_ID } },
      { name: 'empty channel_id', body: { id: MESSAGE_ID, channel_id: '' } },
      { name: 'non-snowflake id', body: { id: 'not-an-id', channel_id: CHANNEL_ID } },
      { name: 'non-snowflake channel_id', body: { id: MESSAGE_ID, channel_id: 'not-a-channel' } },
      { name: 'too-short numeric id', body: { id: '123', channel_id: CHANNEL_ID } },
      { name: 'overlong channel_id', body: { id: MESSAGE_ID, channel_id: '1'.repeat(21) } },
      { name: 'id with whitespace', body: { id: ` ${MESSAGE_ID}`, channel_id: CHANNEL_ID } },
      {
        name: 'unsafe numeric id type',
        body: { id: Number('987654321098765432'), channel_id: CHANNEL_ID },
      },
    ])('rejects a success body with $name', async ({ body }) => {
      mockFetchOnce(body);

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(5);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('incomplete response');
      expectNoWebhookLeak(error);
    });

    it('accepts valid snowflakes above MAX_SAFE_INTEGER and returns them verbatim as strings', async () => {
      const bigId = '1234567890123456789'; // 19 digits > Number.MAX_SAFE_INTEGER
      const bigChannelId = '999999999999999999'; // 18 digits
      expect(Number(BigInt(bigId)) > Number.MAX_SAFE_INTEGER).toBe(true);
      mockFetchOnce({ id: bigId, channel_id: bigChannelId });

      const result = await node.execute({ content: 'hi' } as NodeConfig, mockCtx);

      expect(result).toEqual({ ok: true, messageId: bigId, channelId: bigChannelId });
      expect(typeof result.messageId).toBe('string');
    });

    it.each([
      { name: '204 empty body', body: '', status: 204 },
      { name: '200 empty body', body: '', status: 200 },
      { name: '200 whitespace-only body', body: '   ', status: 200 },
    ])(
      'reports an empty successful response ($name) distinctly — not as malformed JSON',
      async ({ body, status }) => {
        // `new Response('', {status: 204})` is invalid (204 must have a null
        // body), so construct the 204 case with a real null-body response.
        if (status === 204) {
          global.fetch = jest.fn().mockResolvedValue(new Response(null, { status: 204 }));
        } else {
          mockFetchOnce(body, { status });
        }

        let caught: unknown;
        try {
          await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
        } catch (err) {
          caught = err;
        }

        expect.assertions(5);
        expect(isCogniPipeError(caught)).toBe(true);
        const error = caught as CogniPipeError;
        expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect(error.message).toContain('empty successful response');
        expect(error.message).toContain('may have been posted');
        expect(error.message).not.toContain('parsed as JSON');
      },
    );

    it('never leaks a partial token excerpt through the JSON parse failure path', async () => {
      // Regression: the body contains only a FRAGMENT of the token (not the
      // full token, not a webhook path) — exact-needle and structural
      // redaction cannot identify fragments in free text. The malformed-JSON
      // error must therefore carry no body excerpt at all (static message +
      // static cause), or this fragment would appear in the top-level error.
      const fragment = TOKEN.slice(0, 12);
      expect(fragment.length).toBeGreaterThan(0);
      expect(TOKEN).not.toBe(fragment);
      mockFetchOnce(`x${fragment}not-json`, { status: 200 });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(11);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toBe('Discord returned a response that could not be parsed as JSON.');
      expect((error.cause as Error).message).toBe('Discord response body is not valid JSON.');
      expect(error.context).toEqual({ status: 200, outcomeUnknown: true });
      expect(errorSurface(error)).not.toContain(fragment);
      expect(errorSurface(error)).not.toContain(TOKEN);
      expectNoWebhookLeak(error);
    });

    it.each([
      {
        name: 'no message field',
        body: { code: 50035, errors: { content: ['Invalid'] } },
        echoed: '50035',
      },
      { name: 'a non-string message', body: { message: 42 }, echoed: '"message":42' },
    ])(
      'falls back to the raw body on HTTP 400 when the JSON has $name',
      async ({ body, echoed }) => {
        mockFetchOnce(body, { status: 400 });

        let caught: unknown;
        try {
          await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
        } catch (err) {
          caught = err;
        }

        expect.assertions(5);
        expect(isCogniPipeError(caught)).toBe(true);
        const error = caught as CogniPipeError;
        expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        // Discord's own `message` is unavailable, so the raw JSON text is echoed instead.
        expect(error.message).toContain(echoed);
        expectNoWebhookLeak(error);
      },
    );
  });

  describe('structural redaction of echoed webhook paths', () => {
    it('scrubs a different webhook id/token echoed in an error body', async () => {
      mockFetchOnce(
        { message: 'failed for https://discord.com/api/webhooks/999888777/other-secret-token' },
        { status: 400 },
      );

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(5);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('api/webhooks/[redacted]');
      expect(errorSurface(error)).not.toContain('other-secret-token');
      expect(errorSurface(error)).not.toContain('999888777');
    });

    it('scrubs the reconstructed request URL (including ?wait=true) echoed back', async () => {
      mockFetchOnce({ message: `POST ${WEBHOOK_URL}?wait=true failed` }, { status: 400 });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(5);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      // The exact request-URL needle replaces the whole URL first.
      expect(error.message).toContain('POST [redacted] failed');
      expectNoWebhookLeak(error);
    });

    it('scrubs a truncated webhook path echoed in a non-JSON error body', async () => {
      mockFetchOnce('502 from https://discord.com/api/webhooks/999888777/partialsec', {
        status: 502,
      });

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(4);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(errorSurface(error)).not.toContain('partialsec');
      expect(errorSurface(error)).not.toContain('999888777');
    });
  });

  describe('transport failure shapes', () => {
    it('maps a response body read failure to STEP_EXECUTION_FAILED with a sanitized cause', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: () => Promise.reject(new Error(`read failed for ${WEBHOOK_URL}`)),
      } as unknown as Response) as unknown as typeof fetch;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(6);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('read failed');
      expect(error.message).not.toContain('parsed as JSON');
      expectNoWebhookLeak(error);
    });

    it('maps a plain-object rejection (message only) with a sanitized copy as cause', async () => {
      global.fetch = jest.fn().mockRejectedValue({ message: `boom ${WEBHOOK_URL}` }) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(6);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('boom');
      expect(error.cause).toBeInstanceOf(Error);
      expectNoWebhookLeak(error);
    });
  });

  describe('cause-chain sanitization', () => {
    it('sanitizes a coded network error, preserving only safe name/code', async () => {
      const coded = Object.assign(new Error(`connect failed ${WEBHOOK_URL}`), {
        code: 'ECONNRESET',
      });
      global.fetch = jest.fn().mockRejectedValue(coded) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(8);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.cause).not.toBe(coded);
      const cause = error.cause as Error & { code?: string };
      expect(cause.name).toBe('Error');
      expect(cause.code).toBe('ECONNRESET');
      expect(cause.message).toContain('[redacted]');
      expectNoWebhookLeak(error);
    });

    it('sanitizes a nested TypeError cause chain (undici fetch-failed shape)', async () => {
      const inner = Object.assign(new Error(`inner failure ${TOKEN}`), { code: 'ENOTFOUND' });
      const outer = new TypeError('fetch failed', { cause: inner });
      global.fetch = jest.fn().mockRejectedValue(outer) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(10);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      const chain = causeChain(error);
      expect(chain).toHaveLength(2);
      const [outerCopy, innerCopy] = chain as [
        Error & { code?: string },
        Error & { code?: string },
      ];
      expect(outerCopy).not.toBe(outer);
      expect(outerCopy.name).toBe('TypeError');
      // Code salvaged from the (sanitized) nested copy, mirroring GitHub.
      expect(outerCopy.code).toBe('ENOTFOUND');
      expect(innerCopy).not.toBe(inner);
      expect(innerCopy.code).toBe('ENOTFOUND');
      expectNoWebhookLeak(error);
    });

    it('sanitizes a three-level nested chain without retaining originals', async () => {
      const level3 = Object.assign(new Error(`deepest ${TOKEN}`), { code: 'EAI_AGAIN' });
      const level2 = new Error(`middle ${WEBHOOK_URL}`, { cause: level3 });
      const level1 = new TypeError('fetch failed', { cause: level2 });
      global.fetch = jest.fn().mockRejectedValue(level1) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(8);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      const chain = causeChain(error);
      expect(chain).toHaveLength(3);
      expect(chain[0]).not.toBe(level1);
      expect(chain[1]).not.toBe(level2);
      expect(chain[2]).not.toBe(level3);
      expect((chain[2] as Error & { code?: string }).code).toBe('EAI_AGAIN');
      expectNoWebhookLeak(error);
    });

    it('drops custom enumerable properties and original stacks from the cause', async () => {
      const hostile = Object.assign(new Error(`boom ${TOKEN}`), {
        customSecret: TOKEN,
        url: WEBHOOK_URL,
      });
      hostile.stack = `Error: boom\n    at send (${WEBHOOK_URL})`;
      global.fetch = jest.fn().mockRejectedValue(hostile) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(7);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      const cause = error.cause as Error & Record<string, unknown>;
      expect(cause).not.toBe(hostile);
      expect(cause.customSecret).toBeUndefined();
      expect(cause.url).toBeUndefined();
      expect(cause.stack ?? '').not.toContain(TOKEN);
      expectNoWebhookLeak(error);
    });

    it('truncates over-deep cause chains instead of recursing unboundedly', async () => {
      let deep: Error = new Error(`deepest ${TOKEN}`);
      for (let i = 0; i < 8; i += 1) {
        deep = new Error(`level ${i} ${TOKEN}`, { cause: deep });
      }
      global.fetch = jest.fn().mockRejectedValue(deep) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(5);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      // Depth cap (5) bounds the copied chain — originals are unreachable.
      expect(causeChain(error).length).toBeLessThanOrEqual(6);
      expectNoWebhookLeak(error);
    });

    it('survives a rejection whose message and toString both throw', async () => {
      const hostile = Object.create(null) as Record<string, unknown>;
      Object.defineProperty(hostile, 'message', {
        get() {
          throw new Error('message getter exploded');
        },
      });
      Object.defineProperty(hostile, 'toString', {
        value: () => {
          throw new Error('toString exploded');
        },
      });
      global.fetch = jest.fn().mockRejectedValue(hostile) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(4);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('unknown error');
      expect(error.cause).toBeUndefined();
    });

    it('drops hostile name/code values and arbitrary properties instead of copying them', async () => {
      // Regression for the allowlist-scrub mutant: the fixture token itself
      // matches the safe-property shape, so only scrub-then-allowlist drops
      // it — a raw copy (or pattern-only check) would retain the credential
      // in enumerable `name`/`code` fields that inspect/JSON surface.
      const hostile = new Error(`boom ${WEBHOOK_URL}`);
      hostile.name = WEBHOOK_URL;
      Object.assign(hostile, { code: TOKEN, customSecret: TOKEN, url: WEBHOOK_URL });
      global.fetch = jest.fn().mockRejectedValue(hostile) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(11);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      const cause = error.cause as Error & Record<string, unknown>;
      expect(cause).not.toBe(hostile);
      // Hostile name (the full URL) scrubbed to `[redacted]`, which fails
      // the allowlist — so the copy keeps the safe default name.
      expect(cause.name).toBe('Error');
      // Hostile code (the bare token) likewise dropped, never copied raw.
      expect(cause.code).toBeUndefined();
      expect(cause.customSecret).toBeUndefined();
      expect(cause.url).toBeUndefined();
      expect(cause.stack ?? '').not.toContain(TOKEN);
      expect(JSON.stringify(cause)).not.toContain(TOKEN);
      expect(errorSurface(error)).not.toContain(WEBHOOK_URL);
      expect(errorSurface(error)).not.toContain(TOKEN);
      // Safe name/code preservation is proven by the coded/nested tests
      // above (ECONNRESET / TypeError / ENOTFOUND retained on copies).
    });

    it('survives a throwing `cause` getter without leaking or crashing raw', async () => {
      const hostile = new Error('hostile failure');
      Object.defineProperty(hostile, 'cause', {
        get() {
          throw new Error(`getter exploded ${TOKEN}`);
        },
      });
      global.fetch = jest.fn().mockRejectedValue(hostile) as jest.Mock;

      let caught: unknown;
      try {
        await node.execute({ content: 'hi' } as NodeConfig, mockCtx);
      } catch (err) {
        caught = err;
      }

      expect.assertions(5);
      expect(isCogniPipeError(caught)).toBe(true);
      const error = caught as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect(error.message).toContain('hostile failure');
      expectNoWebhookLeak(error);
    });
  });
});
