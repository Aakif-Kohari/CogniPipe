# @cognipipe/node-http

## 0.3.1

### Patch Changes

- Updated dependencies [10652b7]
  - @cognipipe/core@0.9.1
  - @cognipipe/sdk@0.3.5

## 0.3.0

### Minor Changes

- dc9f847: Add the `captureSetCookie` option (default `false`). When enabled, the step output includes `setCookie`, a list of every `Set-Cookie` value from the final response; `headers['set-cookie']` keeps only one. Cookie values are secrets: they are stored in the workflow context and printed by `cognipipe run --verbose`. Before enabling it, check `outputs:` entries and templates that use the whole step result, because they will include the cookies.

## 0.2.4

### Patch Changes

- Updated dependencies [28946ed]
  - @cognipipe/core@0.9.0
  - @cognipipe/types@0.4.0
  - @cognipipe/sdk@0.3.4

## 0.2.3

### Patch Changes

- Updated dependencies [8e90f28]
- Updated dependencies [8e90f28]
  - @cognipipe/types@0.3.1
  - @cognipipe/core@0.8.0
  - @cognipipe/sdk@0.3.3

## 0.2.2

### Patch Changes

- Updated dependencies [54b8faa]
  - @cognipipe/core@0.7.2
  - @cognipipe/sdk@0.3.2

## 0.2.1

### Patch Changes

- Updated dependencies [3f52ebb]
  - @cognipipe/core@0.7.1
  - @cognipipe/sdk@0.3.1

## 0.2.0

### Minor Changes

- f5525ab: `node-http` now resolves redirects itself (max 5 hops, one shared timeout). It refuses an `https:` → `http:` hop and any non-http(s) hop, drops `Authorization`, `Cookie`, `Proxy-Authorization` and `X-Api-Key` when a hop leaves the configured origin, and applies RFC 9110 method rewriting (`303`, and `301`/`302` after a `POST`, become `GET`). Network error text and `.cause` are bounded and have credential-header values redacted. `HttpNodeOutput` is unchanged.

  **Behaviour change:** a workflow that relied on an https→http redirect now fails with `STEP_EXECUTION_FAILED`. A redirect to another origin is still followed, but without `Authorization`, `Cookie`, `Proxy-Authorization` and `X-Api-Key`, so a workflow that relied on those being forwarded may now get a 401 from the second origin.

  A `url` containing `user:password@` and an invalid or unsupported header are rejected before anything is sent. A redirect `Location` containing credentials is refused before the follow-up request, but the first server has already received the original one. Credential-header detection is pattern based (`Authorization`, `Cookie`, `Proxy-Authorization`, `X-Api-Key`, `Api-Key`, `X-Auth-Token`, `X-Goog-Api-Key`, `Ocp-Apim-Subscription-Key`, …) for both the cross-origin drop and error redaction. URLs echoed in errors have their query string replaced with `?[redacted]`. A write that a server answered with `303` (or a `301`/`302` followed as `GET`) stays `outcomeUnknown` if a later hop fails.

- f5525ab: Add an opt-in host allow-list and an outcome-unknown flag. When the operator sets `COGNIPIPE_ALLOWED_HOSTS` (comma-separated hosts, `*.example.com` for subdomains), a `url` or a redirect to any other host is refused; unset or blank means no restriction. A `POST`, `PUT`, `PATCH` or `DELETE` that fails after the request was sent (timeout, dropped connection, unreadable response) now carries `context.outcomeUnknown: true`, because the server may have acted. A refused redirect and any `GET` are never flagged.

### Patch Changes

- Updated dependencies [f5525ab]
- Updated dependencies [f5525ab]
- Updated dependencies [f5525ab]
- Updated dependencies [f5525ab]
- Updated dependencies [f5525ab]
  - @cognipipe/core@0.7.0
  - @cognipipe/sdk@0.3.0
  - @cognipipe/types@0.3.0

## 0.1.14

### Patch Changes

- Updated dependencies [a482273]
  - @cognipipe/core@0.6.1
  - @cognipipe/sdk@0.2.7

## 0.1.13

### Patch Changes

- Updated dependencies [6508d94]
  - @cognipipe/core@0.6.0
  - @cognipipe/types@0.2.0
  - @cognipipe/sdk@0.2.6

## 0.1.12

### Patch Changes

- Updated dependencies [1b0ffbd]
  - @cognipipe/core@0.5.0
  - @cognipipe/sdk@0.2.5

## 0.1.11

### Patch Changes

- Updated dependencies [8f7a64b]
  - @cognipipe/core@0.4.2
  - @cognipipe/sdk@0.2.4

## 0.1.10

### Patch Changes

- Updated dependencies [3d877ba]
  - @cognipipe/core@0.4.1
  - @cognipipe/sdk@0.2.3

## 0.1.9

### Patch Changes

- 394f36a: **Breaking (minor while pre-1.0):** `@cognipipe/core` now rejects duplicate step names and dangling `dependsOn` references at validation time, and interpolation inserts objects/arrays as JSON (previously `"[object Object]"` / comma-joined values).

  Also: add READMEs, LICENSE files and npm metadata (homepage, bugs, keywords) so package pages render on npm. core/cli: fix quadratic memory use in cycle detection. node-http: enforce http(s) URLs and correct README examples and error documentation.

- Updated dependencies [394f36a]
  - @cognipipe/core@0.4.0
  - @cognipipe/sdk@0.2.2
  - @cognipipe/types@0.1.2

## 0.1.8

### Patch Changes

- fe249df: Bump minimum `pnpm` engine requirement to >=11.10.0.
- Updated dependencies [fe249df]
  - @cognipipe/core@0.3.1
  - @cognipipe/sdk@0.2.1
  - @cognipipe/types@0.1.1

## 0.1.7

### Patch Changes

- Updated dependencies [dbfe97a]
  - @cognipipe/sdk@0.2.0

## 0.1.6

### Patch Changes

- Updated dependencies [75137a0]
  - @cognipipe/core@0.3.0
  - @cognipipe/sdk@0.1.4

## 0.1.5

### Patch Changes

- 0955fae: Close remaining test coverage gaps; no runtime behavior change.
- Updated dependencies [0955fae]
  - @cognipipe/core@0.2.1
  - @cognipipe/sdk@0.1.3

## 0.1.4

### Patch Changes

- Updated dependencies [2390241]
  - @cognipipe/core@0.2.0
  - @cognipipe/sdk@0.1.2

## 0.1.3

### Patch Changes

- Updated dependencies [3dcf01f]
  - @cognipipe/core@0.1.1
  - @cognipipe/sdk@0.1.1

## 0.1.2

### Patch Changes

- 11481da: Set the default HTTP request timeout to 30 seconds.

## 0.1.1

### Patch Changes

- 10292ff: Add integration coverage for complete HTTP request and response cycles.

## 0.1.0

### Minor Changes

- 87a448d: Add @cognipipe/node-http: generic HTTP request node supporting GET, POST, PUT, DELETE, and PATCH with configurable headers, body, and timeout. Uses Node.js 22's built-in fetch.
  Fix @cognipipe/sdk: add dual ESM/CJS build (matching @cognipipe/core) so the package resolves correctly under CommonJS test/build tooling.

### Patch Changes

- 7c76492: add "type": "module" for ESM consistency
- 5a956ab: Add engines field declaring Node.js >=22.0.0 and pnpm >=9.0.0 requirements to match root package.json
- d28df2f: Fix ERR_MODULE_NOT_FOUND when consuming compiled ESM output under Node's native module loader. Relative imports across all packages were missing explicit .js extensions — TypeScript's `bundler` moduleResolution compiled these without error, but Node's native ESM resolver requires an exact extension on every relative specifier and has no fallback. Jest's more lenient resolver masked this in every test run, so it was never caught until a real `node dist/index.js` invocation surfaced it. Fixed by adding .js extensions to all relative imports and adding a `moduleNameMapper` to each ESM-mode/CJS-transform Jest config so `ts-jest` can still resolve the real .ts source files despite the literal .js specifiers.
- 44adfa0: Configured OIDC trusted publishing infrastructure

  - Bump pnpm to v10.34.5 and pin Node to v22.14.0 across CI and .nvmrc
  - Add publishConfig.access and files field to all publishable packages
  - Mark stub node packages as private to prevent accidental publishing
  - Update release.yml to use OIDC id-token auth instead of NPM_TOKEN
  - Force npm CLI upgrade in CI to fix known OIDC fallback bug

- Updated dependencies [0cdaffc]
- Updated dependencies [422e723]
- Updated dependencies [35fe8b6]
- Updated dependencies [b46a784]
- Updated dependencies [7c76492]
- Updated dependencies [52aeea5]
- Updated dependencies [5c2b7a8]
- Updated dependencies [d3b0a0a]
- Updated dependencies [30d678e]
- Updated dependencies [74f9a19]
- Updated dependencies [b98eacb]
- Updated dependencies [5a956ab]
- Updated dependencies [b239f6b]
- Updated dependencies [31e1750]
- Updated dependencies [d28df2f]
- Updated dependencies [44adfa0]
- Updated dependencies [87a448d]
- Updated dependencies [d4303da]
- Updated dependencies [8ed1c97]
- Updated dependencies [15ed5ed]
- Updated dependencies [7e35b4c]
- Updated dependencies [ab19f15]
- Updated dependencies [8ed1c97]
- Updated dependencies [41e4c4a]
  - @cognipipe/core@0.1.0
  - @cognipipe/sdk@0.1.0
  - @cognipipe/types@0.1.0
