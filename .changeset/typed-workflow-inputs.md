---
'@cognipipe/types': minor
'@cognipipe/core': minor
'cognipipe': minor
---

Workflows can now declare typed parameters in an `inputs:` block and read them as `{{ inputs.<name> }}`. Pass values with `cognipipe run workflow.yaml --input repo=acme/api` or `--input-file inputs.json`; they are validated before the first step runs. A numeric or boolean input used as a whole node setting still reaches the node as text.
