# @cognipipe/node-transform

Data-transformation node for CogniPipe workflows: pick fields from JSON, parse CSV, fill text templates, query JSON with JSONPath, and extract text with regular expressions.

> **Status:** private package, not yet published to npm. First-publish and
> Trusted Publisher setup on npmjs.com is a maintainer task tracked
> separately — this package stays `"private": true` until that's done.

## TransformNode

One node, five operations. The `operation` field selects which one runs, and
each operation has its own config shape. Every config is validated with Zod
before any work happens. A missing or invalid field fails fast with a message
that names it. Unknown keys are ignored, as in the other nodes, so double-check
optional field names (`delimiter`, `header`, `first`, `mode`, `group`).

| Operation      | What it does                                                                          | Output                                                                     |
| -------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `pick`         | Keeps only the listed top-level fields of an object (or of each element of an array). | `{ operation, result }`                                                    |
| `parseCsv`     | Parses RFC 4180 CSV text into records (or raw rows).                                  | `{ operation, result, rowCount }`                                          |
| `template`     | Fills a `${path}` template from an object.                                            | `{ operation, result }`                                                    |
| `jsonPath`     | Queries JSON with a subset of RFC 9535 (JSONPath).                                    | `{ operation, result, count }`                                             |
| `regexExtract` | Extracts regular-expression matches under hard safety limits.                         | `{ operation, matched, result, groups }` or `{ operation, count, result }` |

No runtime dependencies beyond the CogniPipe workspace packages and `zod` — the
CSV parser, the JSONPath engine and the regex guard are written in-house.

### Why `inputPath` / `dataPath`, and why `${path}`

Two engine behaviors shape this node's config:

1. **`{{ }}` values arrive as text.** `WorkflowExecutor` resolves every `{{ }}`
   expression in a step's config _before_ the node runs. A value interpolated
   into `input` is therefore a string — the engine coerces resolved values with
   `String()` for scalars, and objects and arrays arrive as JSON text. To receive the **live** value instead, the node can read it
   from the execution context itself: put the path in `inputPath` (or
   `dataPath`), **without** `{{ }}` around it.
2. **`{{ }}` is reserved for the engine.** It throws on any expression it
   cannot resolve, so a template that used `{{ }}` placeholders could never
   reach this node. The `template` operation uses `${path}` placeholders
   instead.

An `inputPath` / `dataPath` looks like `steps.fetch-fact.output.body`. The root
key (the text before the first `.` or `[`) is read from the context, and the
rest is resolved with dot paths and `[0]` array indices.

### `pick`

Keeps only the listed top-level fields. Fields that are missing are omitted from
the result — they never appear as `undefined` or `null` placeholders. If the
input is an array, every element is picked individually.

```yaml
steps:
  - name: fetch-fact
    uses: '@cognipipe/node-http'
    config:
      url: 'https://catfact.ninja/fact'
      method: GET

  - name: log-result
    uses: '@cognipipe/node-transform'
    dependsOn: ['fetch-fact']
    config:
      operation: pick
      inputPath: 'steps.fetch-fact.output.body'
      fields: ['fact', 'length']
```

| Field       | Type       | Required | Notes                                                                                             |
| ----------- | ---------- | -------- | ------------------------------------------------------------------------------------------------- |
| `operation` | `'pick'`   | ✅       |                                                                                                   |
| `fields`    | `string[]` | ✅       | At least one top-level key. Nested paths are not supported in v1.                                 |
| `input`     | `string`   | one of   | A JSON string (an object or an array of objects).                                                 |
| `inputPath` | `string`   | one of   | Context path to the value. A JSON string found there is parsed; an object or array is used as-is. |

**Exactly one** of `input` / `inputPath` is required. A non-object input (a
number, a string, `null`) is an error.

Downstream steps read the result with:

```yaml
fact: '{{ steps.log-result.output.result.fact }}'
```

### `parseCsv`

Parses RFC 4180 CSV: quoted fields, `""` as an escaped quote, newlines inside
quotes, CRLF or LF row endings. A leading UTF-8 BOM is stripped and one trailing
newline is ignored. Every cell stays a **string** — `'007'` is not turned into a
number.

```yaml
- name: parse
  uses: '@cognipipe/node-transform'
  config:
    operation: parseCsv
    input: "name,age\nAda,36\nGrace,45"
```

→ `{ operation: 'parseCsv', result: [{ name: 'Ada', age: '36' }, { name: 'Grace', age: '45' }], rowCount: 2 }`

| Field       | Type         | Required | Default | Notes                                                                                                                                         |
| ----------- | ------------ | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `operation` | `'parseCsv'` | ✅       | —       |                                                                                                                                               |
| `input`     | `string`     | ✅       | —       | The CSV text. To parse a value from an earlier step, interpolate it: `'{{ steps.x.output.body }}'`.                                           |
| `delimiter` | `string`     | —        | `','`   | Exactly one character. Cannot be `"`, a carriage return, or a line feed.                                                                      |
| `header`    | `boolean`    | —        | `true`  | `true`: the first row names the columns and `result` is an array of records. `false`: `result` is a `string[][]` that includes the first row. |

Behavior worth knowing:

- **Short rows are padded** with `''` up to the header's width. **Longer rows are
  an error** that names the row — counted the way a spreadsheet counts, so the
  header is row 1 and the first data row is row 2.
- **Duplicate header names are an error** (when `header: true`).
- A **blank line** is a record with one empty cell (padded with `''` in header
  mode), so it appears in `result` and `rowCount`. Only **one** trailing newline
  is dropped; a file ending in two newlines gains a final all-empty record.
- An **empty CSV** and a **header-only CSV** both return `result: []` and
  `rowCount: 0`. `rowCount` counts data rows; the header is not included.
- An **unterminated quote**, or text directly after a closing quote, is an error.

### `template`

Fills `${path}` placeholders from an object. Paths use dots and `[0]` indices:
`${user.name}`, `${items[0].title}`.

```yaml
- name: greet
  uses: '@cognipipe/node-transform'
  dependsOn: ['load-user']
  config:
    operation: template
    template: 'Hello ${name}, you live in ${address.city}.'
    dataPath: 'steps.load-user.output.body'
```

| Field       | Type         | Required | Notes                                                                       |
| ----------- | ------------ | -------- | --------------------------------------------------------------------------- |
| `operation` | `'template'` | ✅       |                                                                             |
| `template`  | `string`     | ✅       | Text containing `${path}` placeholders. Write `\${` for a literal `${`.     |
| `data`      | `object`     | one of   | Inline data. String values may use `{{ }}`, and arrive as text.             |
| `dataPath`  | `string`     | one of   | Context path to an object (an array also works; index it with `${0.name}`). |

> In YAML, write the escape in a plain or single-quoted scalar
> (`template: 'cost \${x}'`); a double-quoted scalar rejects `\$`. In a JSON
> workflow write `\\${`.

**Exactly one** of `data` / `dataPath` is required.

How values are inserted:

| Value                        | Inserted as                          |
| ---------------------------- | ------------------------------------ |
| string                       | as-is — no quoting, no escaping      |
| number, boolean              | `String(value)`                      |
| object, array                | `JSON.stringify(value)`              |
| `undefined`, `null`, missing | **error** that names the placeholder |

Whitespace inside a placeholder is trimmed (`${ name }` equals `${name}`). A `${`
that never closes with `}` is left in the text as-is, the way the engine leaves
an unmatched `{{` alone. An empty `${}` is an error.

### `jsonPath`

Queries a JSON document with a subset of
[RFC 9535](https://www.rfc-editor.org/rfc/rfc9535.html).

```yaml
- name: cheap-books
  uses: '@cognipipe/node-transform'
  dependsOn: ['fetch-store']
  config:
    operation: jsonPath
    inputPath: 'steps.fetch-store.output.body'
    path: '$..book[?@.price < 10].title'
```

| Field       | Type         | Required | Default | Notes                                                                      |
| ----------- | ------------ | -------- | ------- | -------------------------------------------------------------------------- |
| `operation` | `'jsonPath'` | ✅       | —       |                                                                            |
| `path`      | `string`     | ✅       | —       | Starts with `$`, at most 1000 characters.                                  |
| `first`     | `boolean`    | —        | `false` | Return only the first match, or `null`.                                    |
| `input`     | `string`     | one of   | —       | JSON text.                                                                 |
| `inputPath` | `string`     | one of   | —       | Context path. JSON text found there is parsed; a live value is used as-is. |

**Exactly one** of `input` / `inputPath` is required. `result` is an array of
matches, or one value (or `null`) with `first: true`. `count` is always the total
number of matches. Matches are in document order, object members in insertion
order. A path that matches nothing is an empty result, **not** an error.
In a live value, an array hole or an `undefined` member counts as absent, and an object
that is neither a plain object nor an array, such as a `Date`, equals only itself.

#### Supported syntax

| Syntax                   | Meaning                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------ |
| `$`                      | The whole document.                                                                  |
| `.name`                  | Object member.                                                                       |
| `['name']`, `["name"]`   | Object member; escapes `\'` `\"` `\\` `\/` `\b` `\f` `\n` `\r` `\t` `\uXXXX`.        |
| `.*`, `[*]`              | Every member value or array element.                                                 |
| `[2]`, `[-1]`            | Array element; negative counts from the end.                                         |
| `[start:end:step]`       | Array slice; each part optional; a negative step reverses; step `0` selects nothing. |
| `[0,2]`, `['a','b']`     | Union of selectors.                                                                  |
| `..name`, `..*`, `..[…]` | Recursive descent.                                                                   |
| `[?expr]`, `[?(expr)]`   | Filter over array elements or member values.                                         |

Filter expressions support `@` paths, string, number, `true`, `false` and `null`
literals, `== != < <= > >=`, existence tests (`[?@.isbn]`), `&&`, `||`, `!` and
parentheses. Both sides of a comparison must be a literal or an `@` path made of
`.name` and `[n]` steps only. Ordering applies to two numbers or two strings.

#### Not supported (rejected with `NODE_CONFIG_INVALID`)

| Syntax                     | Example                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------- |
| Function extensions        | `$.a.length()`, `$[?match(@.x, 'y')]`                                                   |
| `$` sub-queries in filters | `$[?($.a)]`                                                                             |
| Malformed paths            | unbalanced brackets, unterminated strings, trailing text or blank space, `[01]`, `[-0]` |

The error message names the position of the problem and lists what is supported.

#### Limits

- A single segment may produce at most **10 000** nodes, counting intermediate
  steps: `$.items[*].id` fails on an array of 10 001 items.
- Recursive descent and structural comparison stop at **64** levels of nesting.
- Exceeding either fails with `STEP_EXECUTION_FAILED` naming the limit.
- Run time grows with the size of the path and the document. Avoid chaining
  several `..` segments over large documents.

### `regexExtract`

Extracts text with a JavaScript regular expression.

```yaml
- name: version
  uses: '@cognipipe/node-transform'
  dependsOn: ['fetch-release']
  config:
    operation: regexExtract
    inputPath: 'steps.fetch-release.output.body.tag_name'
    pattern: 'v(?<major>\d+)\.(?<minor>\d+)'
    group: major
```

| Field       | Type                 | Required | Default    | Notes                                           |
| ----------- | -------------------- | -------- | ---------- | ----------------------------------------------- |
| `operation` | `'regexExtract'`     | ✅       | —          |                                                 |
| `pattern`   | `string`             | ✅       | —          | At most 500 characters.                         |
| `flags`     | `string`             | —        | `''`       | Any of `gimsu`, no repeats.                     |
| `mode`      | `'first'` or `'all'` | —        | `'first'`  | `all` adds the `g` flag itself.                 |
| `group`     | `number` or `string` | —        | full match | Capture group index (`0` = full match) or name. |
| `timeoutMs` | `number`             | —        | `100`      | Integer from 10 to 1000.                        |
| `input`     | `string`             | one of   | —          | Text to search.                                 |
| `inputPath` | `string`             | one of   | —          | Context path to a **string**.                   |

**Exactly one** of `input` / `inputPath` is required.

- `first` returns `{ matched, result, groups }`. No match gives `matched: false`,
  `result: null`, `groups: {}`. A group that did not take part is `null`.
- `all` returns `{ count, result }`. Matches in which the selected group did not
  take part are skipped, and `count` is the length of `result`.
- An unknown group **name** is `NODE_CONFIG_INVALID`; a group **index** the
  pattern does not have is `STEP_EXECUTION_FAILED`.

#### Limits

| Limit                 | Value                        |
| --------------------- | ---------------------------- |
| Pattern length        | 500 characters               |
| Input size            | 1 MB (UTF-8)                 |
| Matches in `all` mode | 10 000                       |
| Total returned text   | 4 194 304 characters         |
| Match time            | `timeoutMs` (default 100 ms) |

#### ReDoS

The pattern is written by the workflow author, but the **input is untrusted**.
Matching runs inside `node:vm` with `timeout: timeoutMs`, so catastrophic
backtracking such as `(a+)+$` against a long run of `a` followed by `b` fails with
`regular expression exceeded N ms — simplify the pattern` instead of hanging the
process. The call is synchronous, so the event loop is blocked for up to
`timeoutMs`. `node:vm` is used here only for its time limit; it is not a security
sandbox. Do not build `pattern` from `{{ }}` values that come from untrusted data.

## Errors

- Invalid config → `CogniPipeError(NODE_CONFIG_INVALID)`: an unknown or missing `operation`, an empty `fields` array, both or neither of `input` / `inputPath` (or `data` / `dataPath`), a `delimiter` that is not exactly one character or is a quote or line break, an unsupported JSONPath, or a bad regex pattern, flag, `timeoutMs` or group name. The message names the offending field. When the config schema rejects a field, the error's `context` is `{ path, received }`; `received` is a string cut to 80 characters, a type summary for objects and arrays (`[Object]`, `[Array(length=N)]`), or just the type (`number`, `null`, `undefined`) for anything else. An unsupported JSONPath has `{ position }` instead, and a bad regex pattern or an unknown group name has no `context`.
- Bad data → `CogniPipeError(STEP_EXECUTION_FAILED)`: invalid JSON, a non-object `pick` input, a ragged or malformed CSV, a duplicate header, an `inputPath` / `dataPath` that resolves to nothing (or `null`), a template placeholder that resolves to nothing, a `jsonPath` input that is not JSON, a non-string `regexExtract` input, a missing regex group index, an exceeded JSONPath or regex limit, or a regex that runs past `timeoutMs`. The message names the path, row, or placeholder involved.
- Error messages never dump a whole payload: any untrusted input echoed back is cut to its first 80 characters (the `context` attached to the error is bounded the same way; `cognipipe run` prints it).

## Security notes

- **CSV parsing and templating run no backtracking-prone regex over untrusted input.** The CSV parser is a single-pass state machine and the template renderer is a linear scan; the only regexes involved are the single-class, linear patterns in core's `resolveDotPath` and the root-key split. Hostile input such as `'${'.repeat(60_000)` cannot trigger catastrophic backtracking; the tests pin this with timing checks.
- Keys such as `__proto__` are copied as plain own properties (`Object.fromEntries`), so they cannot pollute a prototype.
- `pick` only reads own properties — it will not return inherited members such as `toString`.
- `jsonPath` uses no `eval`, `new Function` or regex, reads own properties only, and never traverses `__proto__`.
- `regexExtract` runs the author's pattern under a time limit (see [ReDoS](#redos)); this is the one place a backtracking regex runs over untrusted input.
