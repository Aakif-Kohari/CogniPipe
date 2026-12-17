import { z } from 'zod';
import {
  CogniPipeError,
  COGNIPIPE_ERROR_CODES,
  isCogniPipeError,
  describeReceived as coreDescribeReceived,
  boundedErrorText as coreBoundedErrorText,
  sanitizeCause as coreSanitizeCause,
  excerpt as coreExcerpt,
  redactSecrets as coreRedactSecrets,
} from '@cognipipe/core';
import type { IExecutionContext, NodeConfig, NodeOutput } from '@cognipipe/types';
import {
  BaseNode,
  defineConfig,
  describeReceived,
  boundedErrorText,
  sanitizeCause,
  excerpt,
  redactSecrets,
  MAX_RECEIVED_STRING_CHARS,
} from '../index';

/** Concrete subclass exposing the protected validator, mirroring BaseNode.test.ts. */
class ProbeNode extends BaseNode {
  async execute(_config: NodeConfig, _ctx: IExecutionContext): Promise<NodeOutput> {
    return {};
  }

  public callValidateConfig<T>(schema: z.ZodType<T>, raw: unknown): T {
    return this.validateConfig(schema, raw);
  }
}

describe('SDK redaction re-exports', () => {
  it('re-exports the exact same function instances as @cognipipe/core', () => {
    expect(excerpt).toBe(coreExcerpt);
    expect(redactSecrets).toBe(coreRedactSecrets);
    expect(boundedErrorText).toBe(coreBoundedErrorText);
    expect(describeReceived).toBe(coreDescribeReceived);
    expect(sanitizeCause).toBe(coreSanitizeCause);
  });

  it('exposes a working boundedErrorText through the SDK surface', () => {
    expect(boundedErrorText('token abc123 rejected', ['abc123'])).toBe('token [redacted] rejected');
  });
});

describe('defineConfig — bounded context.received', () => {
  const Config = defineConfig(z.object({ url: z.string() }));

  it('reports a non-string rejected scalar verbatim and never leaks sibling keys', () => {
    expect.assertions(4);
    const secret = `https://user:${'p'.repeat(400)}@example.com`;

    try {
      Config.parse({ url: 42, leaked: secret });
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
      expect((err as CogniPipeError).context?.['received']).toBe(42);
      expect(JSON.stringify((err as CogniPipeError).toJSON())).not.toContain('pppppppppp');
    }
  });

  it('reduces a rejected object to a type summary', () => {
    expect.assertions(2);

    try {
      Config.parse({ url: { token: 'super-secret' } });
    } catch (err) {
      expect((err as CogniPipeError).context?.['received']).toBe('[Object]');
      expect(JSON.stringify((err as CogniPipeError).toJSON())).not.toContain('super-secret');
    }
  });

  it('bounds a long rejected string value at the failing path', () => {
    expect.assertions(2);
    const LongString = defineConfig(z.object({ token: z.string().max(4) }));

    try {
      LongString.parse({ token: 'k'.repeat(300) });
    } catch (err) {
      const received = (err as CogniPipeError).context?.['received'] as string;
      expect(received).toContain(`[truncated, ${300 - MAX_RECEIVED_STRING_CHARS} more characters]`);
      expect(received.length).toBeLessThan(300);
    }
  });

  it('still echoes short scalars verbatim', () => {
    expect.assertions(1);

    try {
      Config.parse({ url: 123 });
    } catch (err) {
      expect((err as CogniPipeError).context?.['received']).toBe(123);
    }
  });
});

describe('BaseNode.validateConfig — bounded context.received', () => {
  it('reduces a rejected object to a type summary', () => {
    expect.assertions(3);
    const node = new ProbeNode();

    try {
      node.callValidateConfig(z.object({ url: z.string() }), { url: { key: 'super-secret' } });
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).context?.['received']).toBe('[Object]');
      expect(JSON.stringify((err as CogniPipeError).toJSON())).not.toContain('super-secret');
    }
  });

  it('excerpts a long rejected string', () => {
    expect.assertions(1);
    const node = new ProbeNode();

    try {
      node.callValidateConfig(z.object({ url: z.string().url() }), { url: 'q'.repeat(400) });
    } catch (err) {
      expect((err as CogniPipeError).context?.['received'] as string).toContain('[truncated,');
    }
  });

  it('still echoes a short rejected scalar verbatim', () => {
    expect.assertions(1);
    const node = new ProbeNode();

    try {
      node.callValidateConfig(z.object({ url: z.string() }), { url: 123 });
    } catch (err) {
      expect((err as CogniPipeError).context?.['received']).toBe(123);
    }
  });
});
