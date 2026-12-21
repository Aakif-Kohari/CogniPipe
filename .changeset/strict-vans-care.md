---
'@cognipipe/core': minor
---

Ship a JSON Schema for `workflow.yaml`. Editors with a YAML language server (such as VS Code's Red Hat YAML extension) now offer autocomplete, hover documentation and inline validation for workflow files: add `# yaml-language-server: $schema=https://raw.githubusercontent.com/Aakif-Kohari/CogniPipe/main/packages/core/schema/workflow.schema.json` as the first line of your `workflow.yaml`. The schema is generated from the engine's own validation schema, is published as `@cognipipe/core/workflow.schema.json`, and is available in code through the new `getWorkflowJsonSchema()` export. Rules that span steps (unique step names, `dependsOn` pointing at an existing step) are still checked only by `cognipipe test`.
