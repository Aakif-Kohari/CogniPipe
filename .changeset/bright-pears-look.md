---
cognipipe: patch
---

`cognipipe test` now also checks `dependsOn` for config values that are a path to a step, such as the `inputPath` of the transform node, and not only for `{{ }}` expressions.
