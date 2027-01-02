/* eslint-disable no-console -- this command's entire purpose is printing execution results */
/**
 * @module run
 *
 * Implements the `cognipipe run <workflow-file>` CLI command.
 * Chains WorkflowParser → WorkflowValidator → input coercion → node discovery → WorkflowExecutor.
 */
import { randomUUID } from 'node:crypto';
import { constants, fstatSync, type Stats } from 'node:fs';
import {
  mkdir,
  open,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { Command } from 'commander';
import {
  WorkflowParser,
  WorkflowValidator,
  NodeRegistry,
  WorkflowExecutor,
  CogniPipeError,
  COGNIPIPE_ERROR_CODES,
  isCogniPipeError,
  isOutcomeUnknown,
  excerpt,
  MAX_ERROR_TEXT_CHARS,
  describeReceived,
  sanitizeCause,
} from '@cognipipe/core';
import type { NodeConstructor } from '@cognipipe/core';
import { formatForConsole, toStrictJson } from '../output/json.js';
import { resolveCliInputs } from '../inputs.js';

/** Collects the repeatable `--input` flag in the order given. */
function collectInput(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/**
 * Reads the JSON object given to `--input-file`. Parser text is never echoed, because it quotes
 * the file, which may hold a secret.
 *
 * @throws {CogniPipeError} WORKFLOW_INPUT_INVALID if the file cannot be read, is not valid JSON
 *   or does not hold an object.
 */
async function readInputFile(filePath: string): Promise<Record<string, unknown>> {
  const path = excerpt(filePath, MAX_ERROR_TEXT_CHARS);
  const invalid = (reason: string): CogniPipeError =>
    new CogniPipeError(`--input-file "${path}" ${reason}`, {
      code: COGNIPIPE_ERROR_CODES.WORKFLOW_INPUT_INVALID,
      context: { path },
    });

  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch {
    throw invalid('could not be read. Check that the file exists and you can read it.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid('is not valid JSON.');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalid('must contain a JSON object such as { "repo": "acme/api" }.');
  }
  // Checked above: a non-null, non-array object.
  return parsed as Record<string, unknown>;
}

/**
 * Dynamically discovers and registers all node packages referenced by the workflow.
 *
 * Node discovery protocol:
 *   1. `await import(packageName)` — load the npm package
 *   2. Iterate every export — find the class with `cogniNodeMeta.type === packageName`
 *   3. Register that class with the registry
 *
 * If a package cannot be imported, the reason is printed and the package is skipped.
 * `WorkflowExecutor.run()` then performs its own upfront pass over every step's `uses`
 * and throws `NODE_NOT_REGISTERED` before any step executes.
 *
 * @throws Never — import failures are reported, not re-thrown.
 */
async function discoverAndRegisterNodes(uses: string[], registry: NodeRegistry): Promise<void> {
  for (const packageName of uses) {
    let mod: Record<string, unknown>;
    try {
      mod = (await import(packageName)) as Record<string, unknown>;
    } catch (err) {
      // Not installed, or it threw while loading. Only this message can tell the two apart.
      const reason = sanitizeCause(err)?.message ?? 'a value that is not an Error was thrown';
      console.error(`⚠️  Could not import "${String(describeReceived(packageName))}": ${reason}`);
      continue;
    }

    const matches = Object.values(mod).filter(
      (exported): exported is NodeConstructor =>
        typeof exported === 'function' &&
        'cogniNodeMeta' in exported &&
        (exported as { cogniNodeMeta?: { type: string } }).cogniNodeMeta?.type === packageName,
    );

    if (matches.length > 1) {
      // Ambiguous — the package exports more than one class decorated with the
      // same cogniNodeMeta.type. Don't silently pick one; skip registration
      // entirely so NodeRegistry's upfront pass throws NODE_NOT_REGISTERED with
      // an actionable message, same as an uninstalled package.
      continue;
    }

    if (matches[0]) {
      registry.register(packageName, matches[0]);
    }
  }
}

/**
 * Finds the file that writing to `filePath` would reach, following symlinks even when the final
 * target does not exist yet, and creates the directories that lead to it.
 *
 * Link targets are not normalised as text: after a link to a directory, `..` means the parent of
 * the directory the link points to, which only `realpath()` gets right.
 *
 * @throws {Error} If there are too many links, which includes a loop.
 */
async function resolveDestination(filePath: string): Promise<string> {
  let current = filePath;
  // Up to 40 links, the Linux limit; the last pass confirms the final target is not another link.
  for (let followed = 0; followed <= 40; followed += 1) {
    await mkdir(dirname(current), { recursive: true });
    current = join(await realpath(dirname(current)), basename(current));
    const link = await readlink(current).catch(() => undefined);
    if (link === undefined) {
      return current;
    }
    current = isAbsolute(link) ? link : `${dirname(current)}${sep}${link}`;
  }
  throw new Error('Too many symbolic links');
}

type StandardStream = typeof process.stdout | typeof process.stderr;

/**
 * Returns the process's stdout or stderr when `target` is the file, pipe or socket behind it.
 * Replacing or reopening that file would lose what the command has already printed there.
 */
function standardStreamFor(target: Stats): StandardStream | undefined {
  return [process.stdout, process.stderr].find((_stream, index) => {
    const open = fstatSync(index + 1);
    // Some Windows filesystems report no inode, which would make unrelated files look equal.
    return target.ino !== 0 && open.dev === target.dev && open.ino === target.ino;
  });
}

/**
 * Writes `contents` to a standard stream, rejecting if the stream reports an error.
 *
 * A failed write, such as to a closed pipe, is reported to the callback and then also emitted as
 * an `error` event, which ends the process if nothing is listening.
 */
async function writeToStandardStream(stream: StandardStream, contents: string): Promise<void> {
  await new Promise<void>((done, fail) => {
    stream.once('error', fail);
    stream.write(contents, err => {
      if (err) {
        // The listener stays, so that it receives the event that follows.
        fail(err);
      } else {
        stream.off('error', fail);
        done();
      }
    });
  });
}

/**
 * Writes to a pipe or device without creating or truncating anything.
 *
 * @throws {Error} If the target became a regular file after it was checked.
 */
async function writeStream(filePath: string, contents: string): Promise<void> {
  const handle = await open(filePath, constants.O_WRONLY);
  try {
    if ((await handle.stat()).isFile()) {
      throw new Error('The output target changed while it was being written');
    }
    await handle.writeFile(contents, 'utf8');
  } finally {
    await handle.close();
  }
}

/**
 * Writes `contents` to `filePath`, creating parent directories and replacing any existing file.
 *
 * A regular file is written to a temporary file first and then renamed over the target, so a
 * failed or interrupted write keeps the previous file. This needs write access to the target's
 * directory. On Linux and macOS the result is readable by its owner only (mode 0600), because
 * outputs can hold sensitive data. A symlink is followed, even if its target does not exist yet.
 * A path that leads to this process's stdout or stderr, such as `/dev/stdout`, is appended to
 * that stream. Other pipes and devices are written directly.
 *
 * @throws The underlying filesystem error if a directory or the file cannot be written.
 */
async function writeOutputFile(filePath: string, contents: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const existing = await stat(filePath).catch(() => undefined);
  if (existing !== undefined) {
    const stream = standardStreamFor(existing);
    if (stream !== undefined) {
      await writeToStandardStream(stream, contents);
      return;
    }
    if (!existing.isFile()) {
      await writeStream(filePath, contents);
      return;
    }
  }

  const target = await resolveDestination(filePath);
  const temporary = join(dirname(target), `.cognipipe-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, contents, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(temporary, target);
  } catch (err) {
    // Cleanup is best-effort, so that it never replaces the original error.
    await rm(temporary, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** Parsed flags of `cognipipe run`. */
interface RunOptions {
  verbose: boolean;
  outputFile?: string;
  input: string[];
  inputFile?: string;
}

/**
 * Creates and returns the Commander.js `run` subcommand.
 * Registered in src/index.ts via program.addCommand(createRunCommand()).
 */
export function createRunCommand(): Command {
  return new Command('run')
    .description('Execute a workflow from a YAML or JSON file')
    .argument('<workflow-file>', 'Path to the workflow.yaml or workflow.json file')
    .option('--verbose', 'Print detailed step-level execution output', false)
    .option('--output-file <path>', 'Also write the workflow outputs to this file as JSON')
    .option('--input <key=value>', 'Set a workflow input (repeatable)', collectInput, [])
    .option('--input-file <path>', 'Read workflow inputs from a JSON object file')
    .action(async (workflowFile: string, options: RunOptions) => {
      const filePath = resolve(process.cwd(), workflowFile);

      try {
        // 1. Parse
        const parser = new WorkflowParser();
        const raw = await parser.parseFile(filePath);

        // 2. Validate
        const validator = new WorkflowValidator();
        const config = validator.validate(raw);

        // 3. Convert --input / --input-file before any node package is loaded or run.
        // The engine checks required inputs, enums and defaults in run().
        const fileValues =
          options.inputFile === undefined
            ? {}
            : await readInputFile(resolve(process.cwd(), options.inputFile));
        const inputs = resolveCliInputs(config.inputs ?? {}, options.input, fileValues);

        // 4. Discover and register nodes
        const registry = new NodeRegistry();
        const uniqueUses = [...new Set(config.steps.map(step => step.uses))];
        await discoverAndRegisterNodes(uniqueUses, registry);

        // 5. Execute. A workflow without inputs is run exactly as before.
        const executor = new WorkflowExecutor(registry);
        const result =
          config.inputs === undefined
            ? await executor.run(config)
            : await executor.run(config, { inputs });

        // 6. Output
        if (options.verbose) {
          // istanbul ignore next -- WorkflowExecutor always stores 'steps' in context; the ?? {} fallback is unreachable
          const steps =
            (result.context.toJSON()['steps'] as Record<string, unknown>) ??
            /* istanbul ignore next */ {};
          for (const [name, stepResult] of Object.entries(steps)) {
            console.log(`✅ ${name}:`, formatForConsole(stepResult));
          }
        }

        if (result.stepErrors.length > 0) {
          for (const { stepName, error, outcomeUnknown } of result.stepErrors) {
            const name = excerpt(stepName);
            console.error(`⚠️  Step "${name}" failed (continueOnError): ${error.message}`);
            if (outcomeUnknown === true || isOutcomeUnknown(error)) {
              console.error(
                `⚠️  Step "${name}" may already have taken effect — check the target before re-running it.`,
              );
            }
          }
        }

        console.log(`✅ Workflow "${config.name}" completed — ${config.steps.length} step(s).`);

        if (Object.keys(result.outputs).length > 0) {
          console.log('Outputs:');
          console.log(formatForConsole(result.outputs));
        }

        if (options.outputFile !== undefined) {
          // Not path.resolve(): it removes ".." as text, which is wrong after a directory link.
          const outputPath = isAbsolute(options.outputFile)
            ? options.outputFile
            : `${process.cwd()}${sep}${options.outputFile}`;
          try {
            await writeOutputFile(outputPath, `${toStrictJson(result.outputs)}\n`);
          } catch (writeErr) {
            console.error(
              `❌ Could not write outputs to "${excerpt(outputPath, MAX_ERROR_TEXT_CHARS)}": ${excerpt(String(writeErr), MAX_ERROR_TEXT_CHARS)}`,
            );
            console.error('   The workflow steps already ran; check before running it again.');
            process.exitCode = 1;
            return;
          }
        }

        process.exitCode = 0;
      } catch (err) {
        if (isCogniPipeError(err)) {
          console.error(`❌ [${err.code}] ${err.message}`);
          if (isOutcomeUnknown(err)) {
            const names = err.context?.['outcomeUnknownSteps'];
            const which = Array.isArray(names) ? ` (${names.join(', ')})` : '';
            console.error(
              `⚠️  A failed step${which} may already have taken effect — check the target before re-running the workflow.`,
            );
          }
          if (err.context) {
            console.error('   Details:', formatForConsole(err.context));
          }
        } else {
          console.error('❌ Unexpected error:', err instanceof Error ? err.message : String(err));
        }
        process.exitCode = 1;
      }
    });
}
