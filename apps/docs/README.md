# @cognipipe/docs

The CogniPipe documentation site. It is private and is not published to npm.

The API Reference is generated from the JSDoc in `packages/types`, `packages/core` and
`packages/sdk`, so those packages must be built before the site. On a new clone, run:

```bash
pnpm install
pnpm turbo build --filter=@cognipipe/docs
```

After that, `pnpm --filter @cognipipe/docs start` serves the site locally. Do not edit or commit
anything under `docs/api/`: every build regenerates it.
