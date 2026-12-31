# cognipipe

## 0.4.1

### Patch Changes

- 10652b7: `cognipipe test` now also checks `dependsOn` for config values that are a path to a step, such as the `inputPath` of the transform node, and not only for `{{ }}` expressions.
- Updated dependencies [10652b7]
  - @cognipipe/core@0.9.1

## 0.4.0

### Minor Changes

- 848cbc9: Add `cognipipe completion <bash|zsh>`, which prints a shell completion script. Press Tab to complete subcommands, options, option choices and workflow file names.

## 0.3.1

### Patch Changes

- 9ac7aaa: `cognipipe run` now says why a node package could not be imported, instead of only reporting that the node is not registered. `cognipipe test` names the package to install when `uses` points at a subpath of it.

## 0.3.0

### Minor Changes

- 28946ed: Workflows can now declare an `outputs:` block that exposes named results of a run, so you no longer need to know the internal `steps.<name>.output` layout. Values keep their type (numbers stay numbers, objects stay objects) and can have a `default`. `cognipipe run` prints them and can save them with `--output-file <path>`. In code, read them from `result.outputs`, which is `{}` when none are declared.

  Also in this release:

  - `--output-file` replaces the file only after a complete write and makes it readable by its owner only (Linux and macOS).
  - `cognipipe run` no longer crashes when a result cannot be shown as JSON, such as a BigInt.
  - Paths no longer resolve inherited methods such as `constructor` or `toString`, in outputs and in `{{ }}`.
  - Validation errors no longer show URL passwords found in output names, output paths or `dependsOn`.
  - A workflow that already had a top-level `outputs` key for another purpose is now validated.

### Patch Changes

- Updated dependencies [28946ed]
  - @cognipipe/core@0.9.0
  - @cognipipe/types@0.4.0

## 0.2.2

### Patch Changes

- Updated dependencies [8e90f28]
- Updated dependencies [8e90f28]
  - @cognipipe/types@0.3.1
  - @cognipipe/core@0.8.0

## 0.2.1

### Patch Changes

- Updated dependencies [54b8faa]
  - @cognipipe/core@0.7.2

## 0.2.0

### Minor Changes

- 3f52ebb: `cognipipe test` gains a "Context refs" check: every `{{ steps.<name>... }}` reference must be ordered by dependsOn (transitively), and unknown-step/self references are flagged. The node-availability install hint is now package-manager-neutral instead of hardcoding `pnpm add`.

### Patch Changes

- Updated dependencies [3f52ebb]
  - @cognipipe/core@0.7.1

## 0.1.12

### Patch Changes

- f5525ab: A fatal rejection from `run()` now lists every step whose write may have taken effect in `context.outcomeUnknownSteps`, and `cognipipe run` prints their names. A `Retry-After` above 300 s is no longer retried by the step-level `retry:` either. New `isPreSendFailure()` helper so failures that never left the machine are not reported as `outcomeUnknown`. Rejected URL values no longer echo their query string or fragment.
- f5525ab: `cognipipe run` prints a "may already have taken effect — check the target before re-running" warning when a failed step, fatal or `continueOnError`, reports an unknown outcome.
- Updated dependencies [f5525ab]
- Updated dependencies [f5525ab]
- Updated dependencies [f5525ab]
- Updated dependencies [f5525ab]
  - @cognipipe/core@0.7.0
  - @cognipipe/types@0.3.0

## 0.1.11

### Patch Changes

- Updated dependencies [a482273]
  - @cognipipe/core@0.6.1

## 0.1.10

### Patch Changes

- Updated dependencies [6508d94]
  - @cognipipe/core@0.6.0
  - @cognipipe/types@0.2.0

## 0.1.9

### Patch Changes

- Updated dependencies [1b0ffbd]
  - @cognipipe/core@0.5.0

## 0.1.8

### Patch Changes

- Updated dependencies [8f7a64b]
  - @cognipipe/core@0.4.2

## 0.1.7

### Patch Changes

- Updated dependencies [3d877ba]
  - @cognipipe/core@0.4.1

## 0.1.6

### Patch Changes

- 394f36a: **Breaking (minor while pre-1.0):** `@cognipipe/core` now rejects duplicate step names and dangling `dependsOn` references at validation time, and interpolation inserts objects/arrays as JSON (previously `"[object Object]"` / comma-joined values).

  Also: add READMEs, LICENSE files and npm metadata (homepage, bugs, keywords) so package pages render on npm. core/cli: fix quadratic memory use in cycle detection. node-http: enforce http(s) URLs and correct README examples and error documentation.

- Updated dependencies [394f36a]
  - @cognipipe/core@0.4.0
  - @cognipipe/types@0.1.2

## 0.1.5

### Patch Changes

- fe249df: Bump minimum `pnpm` engine requirement to >=11.10.0.
- Updated dependencies [fe249df]
  - @cognipipe/core@0.3.1
  - @cognipipe/types@0.1.1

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

- b2aaac4: Add 'cognipipe run' command with dynamic node discovery.
- d28df2f: Add cognipipe test command with DAG cycle detection and execution preview
- 5b99143: Bootstraps the CLI package from scratch (package.json, tsconfig, jest config, entry point) and implements the --version / -v flag, reading version from package.json at runtime via createRequire. Uses ESM-mode Jest (via cross-env + --experimental-vm-modules) since import.meta.url requires real ESM, unlike the CommonJS ts-jest pattern used in packages/core.

### Patch Changes

- d28df2f: Fix ERR_MODULE_NOT_FOUND when consuming compiled ESM output under Node's native module loader. Relative imports across all packages were missing explicit .js extensions — TypeScript's `bundler` moduleResolution compiled these without error, but Node's native ESM resolver requires an exact extension on every relative specifier and has no fallback. Jest's more lenient resolver masked this in every test run, so it was never caught until a real `node dist/index.js` invocation surfaced it. Fixed by adding .js extensions to all relative imports and adding a `moduleNameMapper` to each ESM-mode/CJS-transform Jest config so `ts-jest` can still resolve the real .ts source files despite the literal .js specifiers.
- 44adfa0: Configured OIDC trusted publishing infrastructure

  - Bump pnpm to v10.34.5 and pin Node to v22.14.0 across CI and .nvmrc
  - Add publishConfig.access and files field to all publishable packages
  - Mark stub node packages as private to prevent accidental publishing
  - Update release.yml to use OIDC id-token auth instead of NPM_TOKEN
  - Force npm CLI upgrade in CI to fix known OIDC fallback bug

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
