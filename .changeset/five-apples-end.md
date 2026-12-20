---
cognipipe: minor
---

`cognipipe test` gains a "Context refs" check: every `{{ steps.<name>... }}` reference must be ordered by dependsOn (transitively), and unknown-step/self references are flagged. The node-availability install hint is now package-manager-neutral instead of hardcoding `pnpm add`.
