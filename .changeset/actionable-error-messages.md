---
'@cognipipe/core': patch
'@cognipipe/sdk': patch
---

Clearer error messages. A workflow with a missing or wrongly typed field now tells you what to fix, for example a step without `uses` asks for a package name such as "@cognipipe/node-http" instead of printing "Invalid input: expected string, received undefined". Long step names, `dependsOn` targets and node error text are cut short in messages, and parse, cron, schedule, template, node-config, rate-limit-policy and step-failure messages now end with a short hint. Error codes and error details are unchanged.
