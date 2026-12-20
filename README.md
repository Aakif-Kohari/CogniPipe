<div align="center">

# CogniPipe

<img src=".github/assets/cognipipe-banner.png" alt="CogniPipe banner" width="1280" />

**Code-first workflow automation engine.**
Chain AI models, APIs & transforms into type-safe, testable pipelines.

[![CI Status](https://github.com/Aakif-Kohari/CogniPipe/actions/workflows/ci.yml/badge.svg)](https://github.com/Aakif-Kohari/CogniPipe/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Aakif-Kohari/CogniPipe/badge)](https://scorecard.dev/viewer/?uri=github.com/Aakif-Kohari/CogniPipe)
[![OpenSSF Best Practices Badge](https://www.bestpractices.dev/projects/14731/badge)](https://www.bestpractices.dev/projects/14731)
[![OpenSSF Best Practices Baseline](https://www.bestpractices.dev/projects/14731/baseline)](https://www.bestpractices.dev/projects/14731)
[![npm version](https://img.shields.io/npm/v/@cognipipe/core)](https://www.npmjs.com/package/@cognipipe/core)
[![npm version](https://img.shields.io/npm/v/cognipipe)](https://www.npmjs.com/package/cognipipe)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![codecov](https://codecov.io/gh/Aakif-Kohari/CogniPipe/branch/main/graph/badge.svg)](https://codecov.io/gh/Aakif-Kohari/CogniPipe)
[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-brightgreen)](https://nodejs.org)
[![pnpm](https://img.shields.io/badge/maintained%20with-pnpm-cc00ff.svg)](https://pnpm.io)

</div>

---

## What is CogniPipe?

Most workflow automation tools are GUI-first — you click, drag, and pray the export works.
CogniPipe flips this: **workflows are TypeScript-typed YAML files** that live in your repo,
get reviewed in PRs, tested in CI, and version-controlled like everything else.

The engine runs **nodes** — small, focused packages that each wrap one external service or
operation. Chain them together to build AI pipelines, data transforms, or any automated
workflow your team needs.

```yaml
# workflow.yaml
name: summarize-github-issues
version: '1.0.0'
steps:
  - name: fetch-issues
    uses: '@cognipipe/node-github'
    config:
      action: list-issues
      repo: your-org/your-repo
      state: open

  - name: summarize
    uses: '@cognipipe/node-openai'
    dependsOn: ['fetch-issues']
    config:
      model: gpt-4o
      prompt: 'Summarize these issues into a daily digest: {{ steps.fetch-issues.output.text }}'

  - name: post-to-slack
    uses: '@cognipipe/node-slack'
    dependsOn: ['summarize']
    config:
      channel: '#engineering'
      text: '{{ steps.summarize.output.content }}'
```

```bash
cognipipe run workflow.yaml
cognipipe test workflow.yaml
```

> The example above is illustrative: `node-github`, `node-slack` and `node-openai` are not published yet (see [Available Nodes](#available-nodes)).

---

## Architecture

```mermaid
graph LR
  CLI["cognipipe CLI"] --> Parser["WorkflowParser"]
  Parser --> Validator["WorkflowValidator"]
  Validator --> Executor["WorkflowExecutor"]
  Executor --> Registry["NodeRegistry"]
  Registry --> NodeHTTP["@cognipipe/node-http"]
  Registry --> NodeOpenAI["@cognipipe/node-openai"]
  Registry --> NodeN["any community node..."]
  Executor <--> Context["ExecutionContext"]
```

The **core engine** handles parsing, validation, execution, and context management.  
_(Note: `@cognipipe/core`, `@cognipipe/sdk`, `@cognipipe/types`, and `@cognipipe/node-http` are all published to npm and ready to use)._  
**Nodes** are independently versioned npm packages — community contributed and individually tested.

---

## Quick Start

### Prerequisites

- Node.js >= 22.14
- pnpm >= 11.10.0 (contributors only; use corepack enable)

### Install

```bash
npm install -g cognipipe
# or
pnpm add -g cognipipe
```

> The CLI loads node packages from its own installation, so install nodes in the same place (the per-project setup below keeps both together).

### Run your first workflow

```bash
# Scaffold a new workflow project
mkdir my-pipeline && cd my-pipeline
npm init -y
npm install cognipipe @cognipipe/node-http   # nodes must be installed alongside the CLI

cat > workflow.yaml <<'EOF'
name: hello-world
version: '1.0.0'
steps:
  - name: fetch-fact
    uses: '@cognipipe/node-http'
    config:
      url: 'https://catfact.ninja/fact'
      method: GET
EOF

npx cognipipe test workflow.yaml   # validate only, executes nothing
npx cognipipe run workflow.yaml    # execute the workflow
```

### Verifying Package Authenticity

All `@cognipipe/*` packages are published with npm provenance attestations via Trusted Publishing. To verify:

```bash
npm audit signatures
```

This confirms packages were published by the authenticated CI/CD pipeline and have not been tampered with.

---

## Available Nodes

| Node         | Package                     | Status                             | Description                                        |
| ------------ | --------------------------- | ---------------------------------- | -------------------------------------------------- |
| HTTP Request | `@cognipipe/node-http`      | ✅ Published                       | Generic HTTP calls — GET, POST, PUT, DELETE, PATCH |
| OpenAI       | `@cognipipe/node-openai`    | 🔒 Implemented (not yet published) | ChatCompletion, Embeddings (gpt-4o, gpt-3.5-turbo) |
| Anthropic    | `@cognipipe/node-anthropic` | 🔒 Implemented (not yet published) | Claude API (claude-sonnet-5, claude-haiku-4-5)     |
| Slack        | `@cognipipe/node-slack`     | 🔒 Implemented (not yet published) | postMessage, postToThread                          |
| GitHub       | `@cognipipe/node-github`    | 🔒 Implemented (not yet published) | list-issues, get-pr, create-comment                |
| Transform    | `@cognipipe/node-transform` | 🔒 Implemented (not yet published) | pick, parseCsv, template                           |
| Discord      | `@cognipipe/node-discord`   | 🔒 Implemented (not yet published) | Webhook messages, embeds                           |

> **Note:** `@cognipipe/node-http` is the only published node. OpenAI, Anthropic, Slack, GitHub, Transform and Discord are fully implemented and reviewed, but not yet published to npm — they are pending the one-time bootstrap publish.

> **Want a new node?**
> [Request one](https://github.com/Aakif-Kohari/CogniPipe/issues/new?template=node_request.yml)
> or [build one yourself](CONTRIBUTING.md#building-a-new-node) — community contributions welcome!

---

## Building Your Own Node

Every node is a standalone TypeScript package in the `nodes/` directory.
Copy the `node-template/` folder to get started:

```bash
cp -r node-template nodes/node-myservice
cd nodes/node-myservice
```

Implement the `BaseNode` interface:

```typescript
import { BaseNode, CogniNode } from '@cognipipe/sdk';
import type { IExecutionContext, NodeConfig, NodeOutput } from '@cognipipe/types';

/** Sends data to MyService API */
@CogniNode({ type: '@cognipipe/node-myservice', version: '1.0.0' })
export class MyServiceNode extends BaseNode {
  /**
   * Executes the node — called by the workflow engine for each step.
   * @param config - Validated config from workflow.yaml
   * @param ctx - Execution context containing outputs from previous steps
   * @returns NodeOutput containing results accessible to downstream steps
   */
  async execute(config: NodeConfig, ctx: IExecutionContext): Promise<NodeOutput> {
    // your implementation
    return { result: 'done' };
  }
}
```

See [CONTRIBUTING.md](CONTRIBUTING.md#building-a-new-node) for the full guide,
test requirements, and PR checklist.

---

## Monorepo Structure

```
cognipipe/
├── apps/
│   ├── cli/          # The `cognipipe` command-line tool
│   └── docs/         # Documentation site (Docusaurus)
├── packages/
│   ├── core/         # Workflow engine: parser, validator, executor, context
│   ├── sdk/          # BaseNode class — extend this to build nodes
│   ├── types/        # Shared TypeScript interfaces
│   └── testing/      # Test utilities for node authors
├── nodes/            # Community-contributed node packages ← contribute here
├── node-template/    # Copy this to scaffold a new node
└── examples/         # Runnable workflow.yaml examples
```

---

## Contributing

All skill levels are welcome. The most common contribution is a **new node package.**

1. Browse [open issues](https://github.com/Aakif-Kohari/CogniPipe/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee)
2. Comment `.take` on any issue — the bot assigns you instantly
3. You have **48 hours** to open a Draft PR (request an extension anytime)
4. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, conventions, and the PR checklist

---

## Community

|                |                                                                                                                  |
| -------------- | ---------------------------------------------------------------------------------------------------------------- |
| 💬 Questions   | [GitHub Discussions → Help Wanted](https://github.com/Aakif-Kohari/CogniPipe/discussions/categories/help-wanted) |
| 💡 Ideas       | [GitHub Discussions → Ideas](https://github.com/Aakif-Kohari/CogniPipe/discussions/categories/ideas)             |
| 🎉 Show & Tell | [GitHub Discussions → Show & Tell](https://github.com/Aakif-Kohari/CogniPipe/discussions/categories/show-tell)   |
| 🐛 Bug Report  | [Open an issue](https://github.com/Aakif-Kohari/CogniPipe/issues/new?template=bug_report.yml)                    |
| 📋 Roadmap     | [ROADMAP.md](ROADMAP.md)                                                                                         |

---

## Contributors

<!-- readme: collaborators,contributors -start -->
<table>
	<tbody>
		<tr>
            <td align="center">
                <a href="https://github.com/Aakif-Kohari">
                    <img src="https://avatars.githubusercontent.com/u/159609181?v=4" width="80;" alt="Aakif-Kohari"/>
                    <br />
                    <sub><b>Aakif Kohari</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/01luyicheng">
                    <img src="https://avatars.githubusercontent.com/u/172185967?v=4" width="80;" alt="01luyicheng"/>
                    <br />
                    <sub><b>陆奕丞</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/AbhishekSi04">
                    <img src="https://avatars.githubusercontent.com/u/198265808?v=4" width="80;" alt="AbhishekSi04"/>
                    <br />
                    <sub><b>Abhishek Singh</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/Chandana999-chan">
                    <img src="https://avatars.githubusercontent.com/u/232610228?v=4" width="80;" alt="Chandana999-chan"/>
                    <br />
                    <sub><b>Chandana</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/flaviomartil">
                    <img src="https://avatars.githubusercontent.com/u/60192455?v=4" width="80;" alt="flaviomartil"/>
                    <br />
                    <sub><b>Flávio Martil</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/misaelalves99">
                    <img src="https://avatars.githubusercontent.com/u/112561288?v=4" width="80;" alt="misaelalves99"/>
                    <br />
                    <sub><b>Misael Alves</b></sub>
                </a>
            </td>
		</tr>
		<tr>
            <td align="center">
                <a href="https://github.com/soubhagya-behera">
                    <img src="https://avatars.githubusercontent.com/u/228096594?v=4" width="80;" alt="soubhagya-behera"/>
                    <br />
                    <sub><b>Soubhagya Kumar Behera</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/Xayar145">
                    <img src="https://avatars.githubusercontent.com/u/199441672?v=4" width="80;" alt="Xayar145"/>
                    <br />
                    <sub><b>Xayar145</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/erSpell">
                    <img src="https://avatars.githubusercontent.com/u/114104796?v=4" width="80;" alt="erSpell"/>
                    <br />
                    <sub><b>e_r_spell</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/mikemikimike">
                    <img src="https://avatars.githubusercontent.com/u/186855910?v=4" width="80;" alt="mikemikimike"/>
                    <br />
                    <sub><b>mikemikimike</b></sub>
                </a>
            </td>
		</tr>
	<tbody>
</table>
<!-- readme: collaborators,contributors -end -->

## Bots

<!-- readme: bots -start -->
<table>
	<tbody>
		<tr>
            <td align="center">
                <a href="https://github.com/dependabot[bot]">
                    <img src="https://avatars.githubusercontent.com/in/29110?v=4" width="80;" alt="dependabot[bot]"/>
                    <br />
                    <sub><b>dependabot[bot]</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/github-actions[bot]">
                    <img src="https://avatars.githubusercontent.com/in/15368?v=4" width="80;" alt="github-actions[bot]"/>
                    <br />
                    <sub><b>github-actions[bot]</b></sub>
                </a>
            </td>
		</tr>
	<tbody>
</table>
<!-- readme: bots -end -->

---

## Support Policy

CogniPipe is currently in pre-1.0 active development.

- **Latest Release**: Actively maintained with new features, bug fixes, and security patches.
- **Pre-1.0 Versions**: Provided "as-is" with best-effort support. Because CogniPipe is pre-1.0, any release may include breaking changes. Users are strongly encouraged to always run the latest version.

---

## Security & End-of-Life Policy

Security fixes are applied exclusively to the **latest release**.

Due to the pre-1.0 status and solo maintenance of the project, older minor or major versions **do not** receive backported security patches. To ensure your workflows remain secure, please upgrade to the latest version as soon as a security update is published.

---

## License

MIT © [Aakif Kohari](https://github.com/Aakif-Kohari)
