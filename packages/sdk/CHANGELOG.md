# @cognipipe/sdk

## 0.3.5

### Patch Changes

- Updated dependencies [10652b7]
  - @cognipipe/core@0.9.1

## 0.3.4

### Patch Changes

- Updated dependencies [28946ed]
  - @cognipipe/core@0.9.0
  - @cognipipe/types@0.4.0

## 0.3.3

### Patch Changes

- Updated dependencies [8e90f28]
- Updated dependencies [8e90f28]
  - @cognipipe/types@0.3.1
  - @cognipipe/core@0.8.0

## 0.3.2

### Patch Changes

- 54b8faa: Clearer error messages. A workflow with a missing or wrongly typed field now tells you what to fix, for example a step without `uses` asks for a package name such as "@cognipipe/node-http" instead of printing "Invalid input: expected string, received undefined". Long step names, `dependsOn` targets and node error text are cut short in messages, and parse, cron, schedule, template, node-config, rate-limit-policy and step-failure messages now end with a short hint. Error codes and error details are unchanged.
- Updated dependencies [54b8faa]
  - @cognipipe/core@0.7.2

## 0.3.1

### Patch Changes

- Updated dependencies [3f52ebb]
  - @cognipipe/core@0.7.1

## 0.3.0

### Minor Changes

- f5525ab: A fatal rejection from `run()` now lists every step whose write may have taken effect in `context.outcomeUnknownSteps`, and `cognipipe run` prints their names. A `Retry-After` above 300 s is no longer retried by the step-level `retry:` either. New `isPreSendFailure()` helper so failures that never left the machine are not reported as `outcomeUnknown`. Rejected URL values no longer echo their query string or fragment.
- f5525ab: Add shared error-redaction helpers to `@cognipipe/core`, re-exported from `@cognipipe/sdk`: `excerpt`, `redactSecrets`, `boundedErrorText`, `describeReceived`, `sanitizeCause`, plus `MAX_RECEIVED_STRING_CHARS` and `MAX_ERROR_TEXT_CHARS`.

  `WorkflowValidator`, `defineConfig()` and `BaseNode.validateConfig()` now bound the rejected value they put in `CogniPipeError.context.received`: long strings are cut to 80 characters and objects/arrays become a type summary (`[Object]`, `[Array(length=3)]`) instead of being copied verbatim. `cognipipe run` prints `err.context` in full, so this closes a real leak for workflows containing a sensitive literal or a large piped-in value. Short scalars are unchanged.

- f5525ab: Add credential-destination allow-lists and opt-in rate-limit retries for integration nodes. `assertCredentialEnvAllowed()` and `assertCredentialHostAllowed()` let a node refuse to read an environment variable, or send a credential to a host, that the operator has not approved. The policy comes from the process environment (`COGNIPIPE_ALLOWED_ENV_VARS`, `COGNIPIPE_ALLOWED_HOSTS`), never from the untrusted workflow file; unset or blank means no restriction, so existing workflows are unaffected. Also new: `RateLimitPolicySchema` (the shared `rateLimitPolicy` config shape) and `RateLimitError`, which `RetryManager.execute()` retries on HTTP 429 with exponential backoff and `Retry-After` support. `OUTCOME_UNKNOWN_CONTEXT_KEY` and `isOutcomeUnknown` are re-exported from `@cognipipe/core`.

  Also new: `readHeaderSafeCredential()` (trims a header credential and rejects whitespace, control and non-ASCII characters with `NODE_CONFIG_INVALID` before any request; the value is never echoed) and `MAX_RETRY_AFTER_MS`. `RetryManager` now refuses a provider `Retry-After` longer than 300 s (it fails with `STEP_EXECUTION_FAILED` instead of sleeping), and `RateLimitPolicySchema.initialDelayMs` is capped at 60 000.

### Patch Changes

- Updated dependencies [f5525ab]
- Updated dependencies [f5525ab]
- Updated dependencies [f5525ab]
- Updated dependencies [f5525ab]
  - @cognipipe/core@0.7.0
  - @cognipipe/types@0.3.0

## 0.2.7

### Patch Changes

- a482273: Make `CogniPipeError` messages more actionable.
- Updated dependencies [a482273]
  - @cognipipe/core@0.6.1

## 0.2.6

### Patch Changes

- Updated dependencies [6508d94]
  - @cognipipe/core@0.6.0
  - @cognipipe/types@0.2.0

## 0.2.5

### Patch Changes

- Updated dependencies [1b0ffbd]
  - @cognipipe/core@0.5.0

## 0.2.4

### Patch Changes

- Updated dependencies [8f7a64b]
  - @cognipipe/core@0.4.2

## 0.2.3

### Patch Changes

- Updated dependencies [3d877ba]
  - @cognipipe/core@0.4.1

## 0.2.2

### Patch Changes

- 394f36a: **Breaking (minor while pre-1.0):** `@cognipipe/core` now rejects duplicate step names and dangling `dependsOn` references at validation time, and interpolation inserts objects/arrays as JSON (previously `"[object Object]"` / comma-joined values).

  Also: add READMEs, LICENSE files and npm metadata (homepage, bugs, keywords) so package pages render on npm. core/cli: fix quadratic memory use in cycle detection. node-http: enforce http(s) URLs and correct README examples and error documentation.

- Updated dependencies [394f36a]
  - @cognipipe/core@0.4.0
  - @cognipipe/types@0.1.2

## 0.2.1

### Patch Changes

- fe249df: Bump minimum `pnpm` engine requirement to >=11.10.0.
- Updated dependencies [fe249df]
  - @cognipipe/core@0.3.1
  - @cognipipe/types@0.1.1

## 0.2.0

### Minor Changes

- dbfe97a: Add `RetryManager` and `parseRetryAfter` for AiRateLimitPolicy-driven HTTP 429 exponential backoff, with RFC 9110 Retry-After header support.

## 0.1.4

### Patch Changes

- Updated dependencies [75137a0]
  - @cognipipe/core@0.3.0

## 0.1.3

### Patch Changes

- 0955fae: Close remaining test coverage gaps; no runtime behavior change.
- Updated dependencies [0955fae]
  - @cognipipe/core@0.2.1

## 0.1.2

### Patch Changes

- Updated dependencies [2390241]
  - @cognipipe/core@0.2.0

## 0.1.1

### Patch Changes

- Updated dependencies [3dcf01f]
  - @cognipipe/core@0.1.1

## 0.1.0

### Minor Changes

- 422e723: Add '@CogniNode()' class decorator. Validates 'type' (non-empty) and 'version' (strict semver) at decoration time, throws 'CogniPipeError(NODE_INSTANTIATION_FAILED)' on bad input, attaches 'cogniNodeMeta' to class statically.
- d4303da: Add defineConfig() factory for declaring reusable Zod-backed config parsers at node class scope.
- 8ed1c97: Add 'BaseNode' abstract class to '@cognipipe/sdk' and the 'IBaseNode'/'CogniNodeMeta' contract to '@cognipipe/types'.

  Every node package under 'nodes/*' can now extend 'BaseNode' and implement 'execute()', with optional 'beforeExecute'/'afterExecute' lifecycle hooks. The protected 'validateConfig()' helper wraps Zod's '.safeParse()' and throws a consistent 'CogniPipeError(NODE_CONFIG_INVALID)' instead of a raw 'ZodError', matching 'WorkflowValidator''s existing error-formatting convention.

  'IBaseNode' lives in '@cognipipe/types' (not '@cognipipe/sdk') so '@cognipipe/core''s future 'NodeRegistry' can type-check node instances without creating a circular 'types ← core ← sdk ← core' dependency.

### Patch Changes

- 7c76492: add "type": "module" for ESM consistency
- 30d678e: Scaffold the '@cognipipe/sdk' package by adding TypeScript and Jest configuration, package scripts, and an initial public API barrel. This prepares the package for upcoming SDK implementations such as 'BaseNode' and '@CogniNode()'.
- 5a956ab: Add engines field declaring Node.js >=22.0.0 and pnpm >=9.0.0 requirements to match root package.json
- d28df2f: Fix ERR_MODULE_NOT_FOUND when consuming compiled ESM output under Node's native module loader. Relative imports across all packages were missing explicit .js extensions — TypeScript's `bundler` moduleResolution compiled these without error, but Node's native ESM resolver requires an exact extension on every relative specifier and has no fallback. Jest's more lenient resolver masked this in every test run, so it was never caught until a real `node dist/index.js` invocation surfaced it. Fixed by adding .js extensions to all relative imports and adding a `moduleNameMapper` to each ESM-mode/CJS-transform Jest config so `ts-jest` can still resolve the real .ts source files despite the literal .js specifiers.
- 44adfa0: Configured OIDC trusted publishing infrastructure

  - Bump pnpm to v10.34.5 and pin Node to v22.14.0 across CI and .nvmrc
  - Add publishConfig.access and files field to all publishable packages
  - Mark stub node packages as private to prevent accidental publishing
  - Update release.yml to use OIDC id-token auth instead of NPM_TOKEN
  - Force npm CLI upgrade in CI to fix known OIDC fallback bug

- 87a448d: Add @cognipipe/node-http: generic HTTP request node supporting GET, POST, PUT, DELETE, and PATCH with configurable headers, body, and timeout. Uses Node.js 22's built-in fetch.
  Fix @cognipipe/sdk: add dual ESM/CJS build (matching @cognipipe/core) so the package resolves correctly under CommonJS test/build tooling.
- Updated dependencies [0cdaffc]
- Updated dependencies [35fe8b6]
- Updated dependencies [b46a784]
- Updated dependencies [7c76492]
- Updated dependencies [52aeea5]
- Updated dependencies [5c2b7a8]
- Updated dependencies [d3b0a0a]
- Updated dependencies [74f9a19]
- Updated dependencies [b98eacb]
- Updated dependencies [5a956ab]
- Updated dependencies [b239f6b]
- Updated dependencies [31e1750]
- Updated dependencies [d28df2f]
- Updated dependencies [44adfa0]
- Updated dependencies [8ed1c97]
- Updated dependencies [15ed5ed]
- Updated dependencies [7e35b4c]
- Updated dependencies [ab19f15]
- Updated dependencies [8ed1c97]
- Updated dependencies [41e4c4a]
  - @cognipipe/core@0.1.0
  - @cognipipe/types@0.1.0
