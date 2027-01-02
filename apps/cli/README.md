# cognipipe

Code-first workflow automation for developers. Define pipelines as typed YAML, validate them, and run them from the command line. See [CogniPipe](https://github.com/Aakif-Kohari/CogniPipe).

Requires Node.js >= 22.14.

## Install

```bash
npm install -g cognipipe
# or add it to a project: pnpm add cognipipe @cognipipe/node-http
```

## Usage

```bash
cognipipe --version
cognipipe test workflow.yaml            # validate only — never executes a node
cognipipe run workflow.yaml             # execute the workflow
cognipipe run workflow.yaml --verbose   # also print each step's result
cognipipe run workflow.yaml --output-file result.json   # also save the outputs as JSON
cognipipe run workflow.yaml --input repo=acme/api --input channel='#ops'   # set inputs
cognipipe run workflow.yaml --input-file inputs.json    # read inputs from a JSON object
cognipipe completion bash               # print a shell completion script (bash or zsh)
```

`run` and `test` exit `0` on success and `1` on any error.

### Example workflow

```yaml
# workflow.yaml
name: hello-world
version: '1.0.0'
steps:
  - name: fetch-fact
    uses: '@cognipipe/node-http'
    config:
      url: 'https://catfact.ninja/fact'
      method: GET

  - name: post-fact
    uses: '@cognipipe/node-http'
    dependsOn: ['fetch-fact'] # needed to read fetch-fact's output
    config:
      url: 'https://example.com/hook'
      method: POST
      body: '{{ steps.fetch-fact.output.body }}'
```

`cognipipe test` checks structure, that every `dependsOn` name exists, that there are no cycles, that each node package can be resolved, and prints the execution order:

```
Validating workflow: hello-world (1.0.0)
Structure         ✅ Valid
dependsOn refs    ✅ All 1 reference resolves
Circular deps     ✅ No cycles detected
Node availability ✅ @cognipipe/node-http (found)
                  ✅ @cognipipe/node-http (found)
Execution order:
  1. fetch-fact (@cognipipe/node-http)
  2. post-fact  (@cognipipe/node-http)
Result: All checks passed — workflow is ready to run.
```

### Outputs

Declare the results of a run by name. They are read after all steps have finished and keep their type.

```yaml
outputs:
  fact:
    from: steps.fetch-fact.output.body.fact # a plain path, not {{ }}
    default: 'unknown' # used when the path is missing or null
```

`cognipipe run` prints them under `Outputs:`. Everything declared there goes to your terminal or CI log, so do not declare secrets. `--output-file` also writes them to a file, which only its owner can read on Linux and macOS (Windows applies the folder's permissions). It needs write access to the file's folder. It fails, and keeps any previous file, if a value cannot be written as JSON without losing data. As usual in JSON, `undefined` properties, symbol keys and non-enumerable properties are left out, and `-0` is written as `0`. An object with a `toJSON()` method is written as whatever that method returns. If the path leads to the command's own stdout or stderr, such as `/dev/stdout`, the JSON is added to that stream.

### Inputs

Declare the parameters of a workflow under `inputs:` and read them in steps as `{{ inputs.<name> }}`.

```yaml
inputs:
  repo:
    type: string
    description: Repository to summarize, as owner/name
  channel:
    type: string
    enum: ['#ops', '#dev']
    default: '#dev'
  dryRun:
    type: boolean
    default: false
steps:
  - name: fetch
    uses: '@cognipipe/node-github'
    config: { action: list-issues, repo: '{{ inputs.repo }}' }
```

```bash
cognipipe run workflow.yaml --input repo=acme/api --input channel='#ops'
```

- `type` is `string`, `number` or `boolean`. An input is required unless it has a `default` or declares `required: false`. `enum` lists the allowed values of a string or number input.
- An optional input with no default is left out when not supplied, so a step that reads it fails. Give it a default (for example `''`) if a step reads it.
- `--input key=value` can be repeated. It splits on the first `=` only, and later flags override earlier ones.
- `--input-file` reads a JSON object. `--input` flags override its values.
- Numbers must be plain decimal values (not `NaN`, `Infinity` or `0x10`), and booleans exactly `true` or `false`.
- An invalid input exits `1` with `WORKFLOW_INPUT_INVALID` before any step runs.

**Known limitation:** `{{ inputs.x }}` is converted with `String()` like every interpolation, so an input used as the _entire_ value of a numeric or boolean node setting arrives at the node as text (`'42'`). String settings such as a repository, channel or prompt work as expected.

Do not pass secrets as inputs: command-line arguments are visible in shell history and process lists, and rejected values can be echoed in errors.

## Shell completion

`cognipipe completion <bash|zsh>` prints a completion script for subcommands, options, option choices and workflow file names. The script is built from the CLI itself; regenerate it after upgrading. These steps need `cognipipe` on your `PATH` (a global install).

### bash

The `eval` line below works in every bash version. In bash 4 or newer, `source <(cognipipe completion bash)` works too, but in bash 3.2 (the version macOS ships) it loads nothing. On macOS, a login shell reads `~/.bash_profile`, so add the line there.

```bash
# Either load it in every new shell:
echo 'eval "$(cognipipe completion bash)"' >> ~/.bashrc

# Or save it where the bash-completion package finds it (requires that package):
mkdir -p ~/.local/share/bash-completion/completions
cognipipe completion bash > ~/.local/share/bash-completion/completions/cognipipe
```

### zsh

Both methods need zsh's completion system, so `~/.zshrc` must run `compinit`. If it does not already, add this line:

```zsh
autoload -Uz compinit && compinit
```

Then either load the script in every new shell, by adding this line to `~/.zshrc` **after** `compinit`:

```zsh
source <(cognipipe completion zsh)
```

Or save it to a directory on `$fpath`:

```zsh
cognipipe completion zsh > "${fpath[1]}/_cognipipe"
```

If `${fpath[1]}` is not writable, use a directory of your own:

```zsh
mkdir -p ~/.zfunc
cognipipe completion zsh > ~/.zfunc/_cognipipe
```

and add `fpath=(~/.zfunc $fpath)` to `~/.zshrc` **before** `compinit`.

Restart your shell afterwards.

## Nodes

Each step's `uses` is an npm package that exports a CogniPipe node. Install the node packages in the same place as the CLI (the same project, or globally alongside it), because the CLI loads them from its own installation context. Steps with no `dependsOn` run concurrently; use `dependsOn` whenever a step reads another step's output.

Published nodes: [`@cognipipe/node-http`](https://www.npmjs.com/package/@cognipipe/node-http). To build your own, see [`@cognipipe/sdk`](https://www.npmjs.com/package/@cognipipe/sdk).

## Related packages

[`@cognipipe/core`](https://www.npmjs.com/package/@cognipipe/core) · [`@cognipipe/sdk`](https://www.npmjs.com/package/@cognipipe/sdk) · [`@cognipipe/types`](https://www.npmjs.com/package/@cognipipe/types)

## License

MIT © [Aakif Kohari](https://github.com/Aakif-Kohari)
