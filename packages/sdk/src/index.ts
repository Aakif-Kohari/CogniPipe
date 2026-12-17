/**
 * @module @cognipipe/sdk
 *
 * Public API for the CogniPipe SDK.
 * Provides the BaseNode abstract class that every community-contributed node
 * must extend, the @CogniNode() decorator used to register a node's type and
 * version metadata, the NodeConfig type used in execute()'s signature,
 * defineConfig() for declaring a reusable, Zod-backed config parser once at
 * node class scope instead of inlining a schema inside execute(),
 * RetryManager (with RateLimitError and RateLimitPolicySchema) for handling HTTP 429
 * rate limits via AiRateLimitPolicy, the opt-in credential allow-list helpers
 * (assertCredentialEnvAllowed / assertCredentialHostAllowed), and the shared
 * error-redaction helpers every node should use before echoing external text or a
 * caught error.
 *
 * The redaction helpers are implemented in `@cognipipe/core` (the engine needs
 * them too, and core must never depend on sdk) and re-exported here so node
 * authors have a single import surface.
 *
 * @example
 * ```typescript
 * import { BaseNode, CogniNode, defineConfig, RetryManager } from '@cognipipe/sdk';
 * import { boundedErrorText, sanitizeCause, assertCredentialHostAllowed } from '@cognipipe/sdk';
 * import type { NodeConfig, CogniNodeOptions, ConfigDefinition, RateLimitAwareError } from '@cognipipe/sdk';
 * ```
 */
export { BaseNode } from './BaseNode.js';
export { CogniNode } from './decorators/CogniNode.js';
export type { CogniNodeOptions } from './decorators/CogniNode.js';
export type { NodeConfig } from '@cognipipe/types';
export { defineConfig } from './defineConfig.js';
export type { ConfigDefinition } from './defineConfig.js';
export {
  RetryManager,
  RateLimitError,
  parseRetryAfter,
  MAX_RETRY_AFTER_MS,
} from './RetryManager.js';
export type { RateLimitAwareError } from './RetryManager.js';
export { RateLimitPolicySchema } from './rateLimitPolicySchema.js';
export {
  ALLOWED_ENV_VARS_ENV,
  ALLOWED_HOSTS_ENV,
  assertCredentialEnvAllowed,
  assertCredentialHostAllowed,
  readHeaderSafeCredential,
} from './credentialPolicy.js';
export type { CredentialPolicyOptions } from './credentialPolicy.js';
export {
  MAX_RECEIVED_STRING_CHARS,
  MAX_ERROR_TEXT_CHARS,
  excerpt,
  redactSecrets,
  boundedErrorText,
  describeReceived,
  sanitizeCause,
  OUTCOME_UNKNOWN_CONTEXT_KEY,
  isOutcomeUnknown,
  isPreSendFailure,
} from '@cognipipe/core';
