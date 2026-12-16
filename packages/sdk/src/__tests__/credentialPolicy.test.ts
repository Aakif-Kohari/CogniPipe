import { URL } from 'node:url';
import { isCogniPipeError, COGNIPIPE_ERROR_CODES } from '@cognipipe/core';
import {
  ALLOWED_ENV_VARS_ENV,
  ALLOWED_HOSTS_ENV,
  assertCredentialEnvAllowed,
  assertCredentialHostAllowed,
  readHeaderSafeCredential,
} from '../credentialPolicy';

const envOptions = { nodeLabel: 'GitHubNode', field: 'tokenEnv' } as const;
const hostOptions = { nodeLabel: 'GitHubNode', field: 'baseUrl' } as const;

/** Runs fn() and returns what it threw, so each test can assert on the CogniPipeError. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

describe('assertCredentialEnvAllowed', () => {
  it('allows any variable when the policy is unset', () => {
    expect(() =>
      assertCredentialEnvAllowed('ANYTHING_AT_ALL', { ...envOptions, env: {} }),
    ).not.toThrow();
  });

  it('allows any variable when the policy is blank or only commas and whitespace', () => {
    for (const blank of ['', '   ', ' , ,, ']) {
      expect(() =>
        assertCredentialEnvAllowed('ANYTHING', {
          ...envOptions,
          env: { [ALLOWED_ENV_VARS_ENV]: blank },
        }),
      ).not.toThrow();
    }
  });

  it('allows an exact entry and rejects every other name', () => {
    const env = { [ALLOWED_ENV_VARS_ENV]: 'GITHUB_TOKEN' };

    expect(() => assertCredentialEnvAllowed('GITHUB_TOKEN', { ...envOptions, env })).not.toThrow();
    expect(() =>
      assertCredentialEnvAllowed('AWS_SECRET_ACCESS_KEY', { ...envOptions, env }),
    ).toThrow('not listed in COGNIPIPE_ALLOWED_ENV_VARS');
    // Exact means exact: no prefix or case-insensitive match.
    expect(() => assertCredentialEnvAllowed('GITHUB_TOKEN_2', { ...envOptions, env })).toThrow();
    expect(() => assertCredentialEnvAllowed('github_token', { ...envOptions, env })).toThrow();
  });

  it('supports PREFIX* entries and trims whitespace around entries', () => {
    const env = { [ALLOWED_ENV_VARS_ENV]: ' GITHUB_TOKEN , OPENAI_* ' };

    expect(() =>
      assertCredentialEnvAllowed('OPENAI_API_KEY', { ...envOptions, env }),
    ).not.toThrow();
    expect(() => assertCredentialEnvAllowed('OPENAI_', { ...envOptions, env })).not.toThrow();
    expect(() => assertCredentialEnvAllowed('GITHUB_TOKEN', { ...envOptions, env })).not.toThrow();
    expect(() => assertCredentialEnvAllowed('MY_OPENAI_KEY', { ...envOptions, env })).toThrow();
  });

  it('treats a bare * as allow-all', () => {
    const env = { [ALLOWED_ENV_VARS_ENV]: '*' };

    expect(() => assertCredentialEnvAllowed('ANYTHING', { ...envOptions, env })).not.toThrow();
  });

  it('throws NODE_CONFIG_INVALID with the field and policy name in context', () => {
    expect.assertions(4);
    const err = thrownBy(() =>
      assertCredentialEnvAllowed('SECRET', {
        ...envOptions,
        env: { [ALLOWED_ENV_VARS_ENV]: 'GITHUB_TOKEN' },
      }),
    );

    expect(isCogniPipeError(err)).toBe(true);
    if (!isCogniPipeError(err)) {
      return;
    }
    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
    expect(err.message).toContain(
      'GitHubNode is not allowed to read environment variable "SECRET"',
    );
    expect(err.context).toEqual({
      field: 'tokenEnv',
      envVar: 'SECRET',
      policy: ALLOWED_ENV_VARS_ENV,
    });
  });

  it('bounds the echoed variable name so an attacker-sized value cannot flood the error', () => {
    expect.assertions(3);
    const huge = 'X'.repeat(5_000);
    const err = thrownBy(() =>
      assertCredentialEnvAllowed(huge, {
        ...envOptions,
        env: { [ALLOWED_ENV_VARS_ENV]: 'GITHUB_TOKEN' },
      }),
    );

    expect(isCogniPipeError(err)).toBe(true);
    if (!isCogniPipeError(err)) {
      return;
    }
    expect(err.message.length).toBeLessThan(600);
    expect(String(err.context?.['envVar'])).toContain('truncated');
  });

  it('never echoes a value that is not a plausible variable name (a pasted secret)', () => {
    expect.assertions(4);
    const err = thrownBy(() =>
      assertCredentialEnvAllowed('API_KEY=sk-live-0123456789', {
        ...envOptions,
        env: { [ALLOWED_ENV_VARS_ENV]: 'GITHUB_TOKEN' },
      }),
    );

    expect(isCogniPipeError(err)).toBe(true);
    if (!isCogniPipeError(err)) {
      return;
    }
    expect(JSON.stringify([err.message, err.context])).not.toContain('sk-live');
    expect(err.context?.['envVar']).toBe('[not a valid environment variable name]');
    expect(err.message).toContain('not allowed to read environment variable');
  });

  it('ignores a policy variable that is only inherited, not an own property', () => {
    const env = Object.create({ [ALLOWED_ENV_VARS_ENV]: 'GITHUB_TOKEN' }) as Record<
      string,
      string | undefined
    >;

    expect(() => assertCredentialEnvAllowed('SECRET', { ...envOptions, env })).not.toThrow();
  });

  describe('process.env default', () => {
    const original = process.env[ALLOWED_ENV_VARS_ENV];

    afterEach(() => {
      if (original === undefined) {
        delete process.env[ALLOWED_ENV_VARS_ENV];
      } else {
        process.env[ALLOWED_ENV_VARS_ENV] = original;
      }
    });

    it('reads the real environment when no env is passed', () => {
      process.env[ALLOWED_ENV_VARS_ENV] = 'ONLY_THIS';

      expect(() => assertCredentialEnvAllowed('ONLY_THIS', envOptions)).not.toThrow();
      expect(() => assertCredentialEnvAllowed('OTHER', envOptions)).toThrow();
    });
  });
});

describe('assertCredentialHostAllowed', () => {
  it('allows any host when the policy is unset or blank', () => {
    expect(() =>
      assertCredentialHostAllowed('https://evil.example', { ...hostOptions, env: {} }),
    ).not.toThrow();
    expect(() =>
      assertCredentialHostAllowed('https://evil.example', {
        ...hostOptions,
        env: { [ALLOWED_HOSTS_ENV]: ' ' },
      }),
    ).not.toThrow();
  });

  it('allows an exact host (case-insensitively, ignoring port and path) and rejects others', () => {
    const env = { [ALLOWED_HOSTS_ENV]: 'api.github.com' };

    expect(() =>
      assertCredentialHostAllowed('https://api.github.com/repos/x/y', { ...hostOptions, env }),
    ).not.toThrow();
    expect(() =>
      assertCredentialHostAllowed('https://API.GitHub.com:8443/x', { ...hostOptions, env }),
    ).not.toThrow();
    expect(() =>
      assertCredentialHostAllowed(new URL('https://api.github.com'), { ...hostOptions, env }),
    ).not.toThrow();
    expect(() =>
      assertCredentialHostAllowed('https://evil.example/', { ...hostOptions, env }),
    ).toThrow('not listed in COGNIPIPE_ALLOWED_HOSTS');
  });

  it('matches *.suffix against subdomains only', () => {
    const env = { [ALLOWED_HOSTS_ENV]: '*.example.com' };

    expect(() =>
      assertCredentialHostAllowed('https://a.example.com', { ...hostOptions, env }),
    ).not.toThrow();
    expect(() =>
      assertCredentialHostAllowed('https://a.b.example.com', { ...hostOptions, env }),
    ).not.toThrow();
    // The apex itself, and look-alike hosts, must not match.
    expect(() =>
      assertCredentialHostAllowed('https://example.com', { ...hostOptions, env }),
    ).toThrow();
    expect(() =>
      assertCredentialHostAllowed('https://evilexample.com', { ...hostOptions, env }),
    ).toThrow();
    expect(() =>
      assertCredentialHostAllowed('https://example.com.evil.example', { ...hostOptions, env }),
    ).toThrow();
  });

  it('accepts a mixed list and an uppercase pattern', () => {
    const env = { [ALLOWED_HOSTS_ENV]: 'api.openai.com, *.Anthropic.com' };

    expect(() =>
      assertCredentialHostAllowed('https://api.openai.com', { ...hostOptions, env }),
    ).not.toThrow();
    expect(() =>
      assertCredentialHostAllowed('https://api.anthropic.com', { ...hostOptions, env }),
    ).not.toThrow();
  });

  it('treats a bare * as allow-all', () => {
    expect(() =>
      assertCredentialHostAllowed('https://anything.example', {
        ...hostOptions,
        env: { [ALLOWED_HOSTS_ENV]: '*' },
      }),
    ).not.toThrow();
  });

  it('throws NODE_CONFIG_INVALID with host and policy in context', () => {
    expect.assertions(4);
    const err = thrownBy(() =>
      assertCredentialHostAllowed('https://evil.example/steal', {
        ...hostOptions,
        env: { [ALLOWED_HOSTS_ENV]: 'api.github.com' },
      }),
    );

    expect(isCogniPipeError(err)).toBe(true);
    if (!isCogniPipeError(err)) {
      return;
    }
    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
    expect(err.message).toContain('send credentials to host "evil.example"');
    expect(err.context).toEqual({
      field: 'baseUrl',
      host: 'evil.example',
      policy: ALLOWED_HOSTS_ENV,
    });
  });

  describe('process.env default', () => {
    const original = process.env[ALLOWED_HOSTS_ENV];

    afterEach(() => {
      if (original === undefined) {
        delete process.env[ALLOWED_HOSTS_ENV];
      } else {
        process.env[ALLOWED_HOSTS_ENV] = original;
      }
    });

    it('reads the real environment when no env is passed', () => {
      process.env[ALLOWED_HOSTS_ENV] = 'api.github.com';

      expect(() =>
        assertCredentialHostAllowed('https://api.github.com', hostOptions),
      ).not.toThrow();
      expect(() => assertCredentialHostAllowed('https://evil.example', hostOptions)).toThrow();
    });
  });
});

describe('readHeaderSafeCredential', () => {
  it('trims surrounding whitespace, as fetch does for a header value', () => {
    expect(readHeaderSafeCredential('  sk-abc123 \n', 'API_KEY', 'TestNode')).toBe('sk-abc123');
  });

  it.each([undefined, '', '   ', '\n'])(
    'returns undefined for the unset or blank value %p',
    raw => {
      expect(readHeaderSafeCredential(raw, 'API_KEY', 'TestNode')).toBeUndefined();
    },
  );

  it.each([
    ['an internal newline', 'sk-abc\ndef'],
    ['an internal space', 'sk abc'],
    ['a tab', 'sk\tabc'],
    ['a non-ASCII character', 'sk-äbc'],
  ])('rejects %s without echoing the value', (_label, raw) => {
    const err = thrownBy(() => readHeaderSafeCredential(raw, 'API_KEY', 'TestNode'));

    expect(isCogniPipeError(err)).toBe(true);
    if (!isCogniPipeError(err)) {
      return;
    }
    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
    expect(err.message).toContain('TestNode cannot send it as a header');
    expect(JSON.stringify([err.message, err.context])).not.toMatch(/abc|äbc/);
    expect(err.context).toEqual({ envVar: 'API_KEY' });
  });

  it('never echoes a variable "name" that is really a pasted secret', () => {
    const err = thrownBy(() => readHeaderSafeCredential('a b', 'KEY=sk-live-123', 'TestNode'));

    expect(JSON.stringify(err)).not.toContain('sk-live');
  });
});
