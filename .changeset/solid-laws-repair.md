---
'@cognipipe/core': minor
'@cognipipe/types': minor
cognipipe: minor
---

Workflows can now declare an `outputs:` block that exposes named results of a run, so you no longer need to know the internal `steps.<name>.output` layout. Values keep their type (numbers stay numbers, objects stay objects) and can have a `default`. `cognipipe run` prints them and can save them with `--output-file <path>`. In code, read them from `result.outputs`, which is `{}` when none are declared.

Also in this release:

- `--output-file` replaces the file only after a complete write and makes it readable by its owner only (Linux and macOS).
- `cognipipe run` no longer crashes when a result cannot be shown as JSON, such as a BigInt.
- Paths no longer resolve inherited methods such as `constructor` or `toString`, in outputs and in `{{ }}`.
- Validation errors no longer show URL passwords found in output names, output paths or `dependsOn`.
- A workflow that already had a top-level `outputs` key for another purpose is now validated.
