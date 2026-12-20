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
