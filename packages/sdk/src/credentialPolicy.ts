/**
 * @module credentialPolicy
 *
 * Opt-in allow-lists that bind a node's credential to a destination.
 *
 * Integration nodes read a secret from `process.env[<tokenEnv | apiKeyEnv>]` and send it to
 * `baseUrl`. Both are free-form strings in the workflow file, which is untrusted input: a
 * malicious or compromised workflow could name any environment variable and point `baseUrl`
 * at a host it controls, turning the node into a secret exfiltration channel.
 *
 * The allow-lists therefore come from the operator's environment (the process that runs
 * `cognipipe run`), never from the workflow file, which could simply grant itself access.
 *
 * | Variable                    | Restricts                      | Entry forms                          |
 * | --------------------------- | ------------------------------ | ------------------------------------ |
 * | `COGNIPIPE_ALLOWED_ENV_VARS` | which env vars a node may read | `GITHUB_TOKEN`, `OPENAI_*`           |
 * | `COGNIPIPE_ALLOWED_HOSTS`    | which hosts a node may call    | `api.github.com`, `*.example.com`    |
 *
 * Both are comma-separated. A variable that is unset or blank means "no restriction", so the
 * policy is strictly opt-in and existing workflows keep working unchanged.
 */

import { URL } from 'node:url';
import { CogniPipeError, COGNIPIPE_ERROR_CODES, excerpt } from '@cognipipe/core';

/** The shape of `process.env`, spelled out so this file needs no `NodeJS` namespace global. */
type Environment = Readonly<Record<string, string | undefined>>;

/** Name of the environment variable that lists the credential variables nodes may read. */
export const ALLOWED_ENV_VARS_ENV = 'COGNIPIPE_ALLOWED_ENV_VARS';

/** Name of the environment variable that lists the hosts nodes may send credentials to. */
export const ALLOWED_HOSTS_ENV = 'COGNIPIPE_ALLOWED_HOSTS';

/** Options accepted by the `assert...` helpers. */
export interface CredentialPolicyOptions {
  /** Label used in the error message, e.g. `GitHubNode`. */
  nodeLabel: string;
  /** The config field being checked (`tokenEnv`, `apiKeyEnv`, `baseUrl`), recorded in `context`. */
  field: string;
  /** Environment to read the policy from. Defaults to `process.env`. */
  env?: Environment;
}

/** Longest value echoed back in a policy error. */
const MAX_ECHOED_CHARS = 80;

/** What a POSIX environment variable name looks like. Anything else is never echoed. */
const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The variable name as it may appear in an error. A config field that should hold a NAME is
 * sometimes filled with the secret itself ("KEY=abc…"), so only a plausible name is echoed.
 */
function describeEnvVarName(name: string): string {
  return ENV_VAR_NAME.test(name)
    ? excerpt(name, MAX_ECHOED_CHARS)
    : '[not a valid environment variable name]';
}

/** Reads a comma-separated policy list, or `undefined` when unset or blank. */
function readPolicyList(name: string, env: Environment): string[] | undefined {
  // Own-property check: process.env['toString'] would otherwise be an inherited function.
  const raw = Object.hasOwn(env, name) ? env[name] : undefined;
  if (typeof raw !== 'string') {
    return undefined;
  }
  const entries = raw
    .split(',')
    .map(entry => entry.trim())
    .filter(entry => entry.length > 0);
  return entries.length > 0 ? entries : undefined;
}

/** True when `name` matches an exact entry, a `PREFIX*` entry, or a bare `*`. */
function envNameMatches(name: string, entry: string): boolean {
  if (entry === '*') {
    return true;
  }
  if (entry.endsWith('*')) {
    return name.startsWith(entry.slice(0, -1));
  }
  return name === entry;
}

/** True when `host` matches an exact entry, a `*.suffix` entry (subdomains only), or a bare `*`. */
function hostMatches(host: string, entry: string): boolean {
  const pattern = entry.toLowerCase();
  if (pattern === '*') {
    return true;
  }
  if (pattern.startsWith('*.')) {
    // `*.example.com` covers `a.example.com` and `a.b.example.com`, but not `example.com` itself
    // and not `evilexample.com`.
    return host.endsWith(pattern.slice(1));
  }
  return host === pattern;
}

/**
 * Throws unless `envVarName` is permitted by `COGNIPIPE_ALLOWED_ENV_VARS`.
 * Does nothing when that variable is unset or blank.
 *
 * Call it BEFORE reading `process.env[envVarName]`, so a disallowed variable is never touched.
 *
 * @param envVarName - The environment variable NAME the workflow asked the node to read.
 * @param options - Node label, config field name and (for tests) the environment to read.
 * @throws {CogniPipeError} NODE_CONFIG_INVALID when the policy is set and `envVarName` is not listed.
 *
 * @example
 * ```typescript
 * assertCredentialEnvAllowed(cfg.tokenEnv, { nodeLabel: 'GitHubNode', field: 'tokenEnv' });
 * const token = process.env[cfg.tokenEnv];
 * ```
 */
export function assertCredentialEnvAllowed(
  envVarName: string,
  options: CredentialPolicyOptions,
): void {
  const allowed = readPolicyList(ALLOWED_ENV_VARS_ENV, options.env ?? process.env);
  if (allowed === undefined || allowed.some(entry => envNameMatches(envVarName, entry))) {
    return;
  }
  throw new CogniPipeError(
    `${options.nodeLabel} is not allowed to read environment variable "${describeEnvVarName(envVarName)}": it is not listed in ${ALLOWED_ENV_VARS_ENV}. ` +
      `Use an allowed variable for "${options.field}", or ask whoever runs this workflow to add it to ${ALLOWED_ENV_VARS_ENV}.`,
    {
      code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID,
      context: {
        field: options.field,
        envVar: describeEnvVarName(envVarName),
        policy: ALLOWED_ENV_VARS_ENV,
      },
    },
  );
}

/**
 * Throws unless the host of `url` is permitted by `COGNIPIPE_ALLOWED_HOSTS`.
 * Does nothing when that variable is unset or blank. Only the hostname is compared (no port).
 *
 * Call it BEFORE sending anything, and for every redirect hop when a node follows redirects.
 *
 * @param url - The URL the node is about to call.
 * @param options - Node label, config field name and (for tests) the environment to read.
 * @throws {CogniPipeError} NODE_CONFIG_INVALID when the policy is set and the host is not listed.
 *
 * @example
 * ```typescript
 * assertCredentialHostAllowed(baseUrl, { nodeLabel: 'GitHubNode', field: 'baseUrl' });
 * ```
 */
export function assertCredentialHostAllowed(
  url: string | URL,
  options: CredentialPolicyOptions,
): void {
  const allowed = readPolicyList(ALLOWED_HOSTS_ENV, options.env ?? process.env);
  if (allowed === undefined) {
    return;
  }
  const host = (typeof url === 'string' ? new URL(url) : url).hostname.toLowerCase();
  if (allowed.some(entry => hostMatches(host, entry))) {
    return;
  }
  throw new CogniPipeError(
    `${options.nodeLabel} is not allowed to send credentials to host "${excerpt(host, MAX_ECHOED_CHARS)}": it is not listed in ${ALLOWED_HOSTS_ENV}. ` +
      `Use an allowed host for "${options.field}", or ask whoever runs this workflow to add it to ${ALLOWED_HOSTS_ENV}.`,
    {
      code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID,
      context: {
        field: options.field,
        host: excerpt(host, MAX_ECHOED_CHARS),
        policy: ALLOWED_HOSTS_ENV,
      },
    },
  );
}

/**
 * Normalizes a credential that will be sent in an HTTP header.
 *
 * fetch trims leading and trailing whitespace from header values, so redaction must key on the
 * trimmed value; whitespace, control or non-ASCII characters inside the value make fetch throw
 * BEFORE anything is sent, which would otherwise be misreported as an unknown-outcome write.
 *
 * @param raw - The value read from the environment variable.
 * @param envVar - The variable NAME, used (bounded) in the error.
 * @param nodeLabel - Label used in the error message, e.g. `ClaudeNode`.
 * @returns The trimmed credential, or `undefined` when unset or blank so the caller keeps its own
 *   "is not set" error.
 * @throws {CogniPipeError} NODE_CONFIG_INVALID when the value cannot be sent as a header. The
 *   value is never echoed.
 *
 * @example
 * ```typescript
 * const apiKey = readHeaderSafeCredential(process.env[cfg.apiKeyEnv], cfg.apiKeyEnv, 'ClaudeNode');
 * ```
 */
export function readHeaderSafeCredential(
  raw: string | undefined,
  envVar: string,
  nodeLabel: string,
): string | undefined {
  // An inherited name such as "toString" makes process.env return a function, not a string.
  const value = typeof raw === 'string' ? raw.trim() : undefined;
  if (!value) {
    return undefined;
  }
  if (/[^\x21-\x7e]/.test(value)) {
    throw new CogniPipeError(
      `Environment variable "${describeEnvVarName(envVar)}" contains whitespace, control or non-ASCII characters, so ${nodeLabel} cannot send it as a header. Remove the stray characters from the variable's value.`,
      {
        code: COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID,
        context: { envVar: describeEnvVarName(envVar) },
      },
    );
  }
  return value;
}
