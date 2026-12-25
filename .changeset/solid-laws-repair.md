---
'@cognipipe/core': minor
'@cognipipe/types': minor
cognipipe: minor
---

Workflows can now declare an `outputs:` block that exposes named results of a run, so you no longer need to know the internal `steps.<name>.output` layout. Values keep their type (numbers stay numbers, objects stay objects) and can have a `default`. `cognipipe run` prints them and can save them with `--output-file <path>`. In code, read them from `result.outputs`, which is `{}` when none are declared.
