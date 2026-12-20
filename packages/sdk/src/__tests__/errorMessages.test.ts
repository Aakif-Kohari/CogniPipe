/**
 * @module errorMessages.test
 *
 * Pins the actionable-message rubric for the sdk call sites changed by issue #227.
 */

import { z } from 'zod';
import { isCogniPipeError, COGNIPIPE_ERROR_CODES } from '@cognipipe/core';
import type { CogniPipeError } from '@cognipipe/core';
import { BaseNode } from '../BaseNode';
import { defineConfig } from '../defineConfig';
import { CogniNode } from '../decorators/CogniNode';
import { RateLimitPolicySchema } from '../rateLimitPolicySchema';

function thrown(fn: () => unknown): CogniPipeError {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(isCogniPipeError(caught)).toBe(true);
  return caught as CogniPipeError;
}

class Probe extends BaseNode {
  async execute(): Promise<Record<string, unknown>> {
    return {};
  }
  check<T>(schema: z.ZodType<T>, raw: unknown): T {
    return this.validateConfig(schema, raw);
  }
}

describe('node config messages', () => {
  const schema = z.object({ url: z.string() });

  it.each([
    ['BaseNode.validateConfig', () => new Probe().check(schema, {})],
    ['defineConfig().parse', () => defineConfig(schema).parse({})],
  ])('%s ends with a period and keeps context', (_label, run) => {
    const err = thrown(run);
    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
    expect(err.message.startsWith('Node config validation failed at "url": ')).toBe(true);
    expect(err.message.endsWith('.')).toBe(true);
    expect(Object.keys(err.context ?? {}).sort()).toEqual(['path', 'received']);
    expect(Object.keys(err.toJSON()).sort()).toEqual(['code', 'context', 'message', 'name']);
  });

  it('does not double the period when the schema message already ends in one', () => {
    const s = z.object({ url: z.string({ error: 'Config "url" must be a string.' }) });
    expect(thrown(() => new Probe().check(s, {})).message.endsWith('string.')).toBe(true);
    expect(thrown(() => defineConfig(s).parse({})).message.endsWith('..')).toBe(false);
  });
});

describe('@CogniNode() version message', () => {
  it('bounds the echoed version but keeps the full value in context', () => {
    const long = 'v'.repeat(5000);
    const err = thrown(() => {
      @CogniNode({ type: '@x/y', version: long })
      class Bad extends BaseNode {
        async execute(): Promise<Record<string, unknown>> {
          return {};
        }
      }
      return Bad;
    });
    expect(err.message.length).toBeLessThan(500);
    expect(err.message.endsWith('".')).toBe(true);
    expect(err.context?.['receivedVersion']).toBe(long);
  });
});

describe('@CogniNode() with an untyped version', () => {
  it.each([[undefined], [null], [42]])(
    'still throws the structured error for version %p',
    version => {
      const err = thrown(() => {
        @CogniNode({ type: '@x/y', version: version as unknown as string })
        class Bad extends BaseNode {
          async execute(): Promise<Record<string, unknown>> {
            return {};
          }
        }
        return Bad;
      });
      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_INSTANTIATION_FAILED);
      expect(err.context?.['receivedVersion']).toBe(version);
    },
  );
});

describe('rateLimitPolicy messages', () => {
  const ok = { maxRetries: 3, initialDelayMs: 1000 };

  it.each([
    [
      'maxRetries type',
      { ...ok, maxRetries: 'x' },
      '"rateLimitPolicy.maxRetries" must be a number',
    ],
    [
      'maxRetries int',
      { ...ok, maxRetries: 1.5 },
      '"rateLimitPolicy.maxRetries" must be a whole number',
    ],
    [
      'maxRetries low',
      { ...ok, maxRetries: 0 },
      '"rateLimitPolicy.maxRetries" must be between 1 and 10',
    ],
    [
      'maxRetries high',
      { ...ok, maxRetries: 11 },
      '"rateLimitPolicy.maxRetries" must be between 1 and 10',
    ],
    [
      'delay type',
      { ...ok, initialDelayMs: 'x' },
      '"rateLimitPolicy.initialDelayMs" must be a number of milliseconds',
    ],
    [
      'delay int',
      { ...ok, initialDelayMs: 100.5 },
      '"rateLimitPolicy.initialDelayMs" must be a whole number of milliseconds',
    ],
    [
      'delay low',
      { ...ok, initialDelayMs: 99 },
      '"rateLimitPolicy.initialDelayMs" must be between 100 and 60000 milliseconds',
    ],
    [
      'delay high',
      { ...ok, initialDelayMs: 60_001 },
      '"rateLimitPolicy.initialDelayMs" must be between 100 and 60000 milliseconds',
    ],
    [
      'respectRetryAfter',
      { ...ok, respectRetryAfter: 'yes' },
      '"rateLimitPolicy.respectRetryAfter" must be a boolean (true or false)',
    ],
    [
      'object',
      'always',
      '"rateLimitPolicy" must be an object with "maxRetries" and "initialDelayMs"',
    ],
  ])('%s', (_label, raw, message) => {
    const result = RateLimitPolicySchema.safeParse(raw);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(message);
  });
});
