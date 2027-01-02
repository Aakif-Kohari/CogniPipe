/**
 * @module inputs
 *
 * Runtime validation of the values a caller supplies for a workflow's `inputs:` block.
 * Pure: no context, no registry, no I/O. The engine is strict and never turns a string into a
 * number or a boolean; only the CLI parses text.
 *
 * Known limitation: `{{ inputs.<name> }}` is converted with `String()` like every interpolation,
 * so an input used as the entire value of a numeric or boolean node setting arrives at the node
 * as text (`'42'`). Typed whole-value interpolation is a separate follow-up.
 */

import type { WorkflowInputConfig } from '@cognipipe/types';
import { CogniPipeError } from '../errors/CogniPipeError.js';
import { COGNIPIPE_ERROR_CODES } from '../errors/errorCodes.js';
import { describeReceived } from '../errors/redaction.js';

/** One rejected input. */
export interface InputProblem {
  /** The input name, with URL credentials masked and the length bounded. */
  name: string;
  /** A complete, actionable sentence. */
  reason: string;
}

/** Redacted and bounded copy of a caller-supplied name. */
function safeName(name: string): string {
  return String(describeReceived(name));
}

/** A rejected value as short, safe, JSON-quoted text. Never throws. */
function shown(value: unknown): string {
  return String(JSON.stringify(describeReceived(value)));
}

/** The JS type of a rejected value, naming `null` and arrays as such. */
function typeName(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  return Array.isArray(value) ? 'array' : typeof value;
}

/** The single error that lists every problem at once. */
function invalidInputs(problems: InputProblem[]): CogniPipeError {
  return new CogniPipeError(
    `Workflow inputs are invalid: ${problems.map(problem => problem.reason).join(' ')}`,
    { code: COGNIPIPE_ERROR_CODES.WORKFLOW_INPUT_INVALID, context: { problems } },
  );
}

/** Why `value` is not acceptable for `config`, or `undefined` when it is. */
function problemWith(value: unknown, config: WorkflowInputConfig): string | undefined {
  if (typeof value !== config.type) {
    return `must be a ${config.type}, but received ${typeName(value)} ${shown(value)}.`;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return `must be a finite number, but received ${String(value)}.`;
  }
  if (config.enum !== undefined && !config.enum.some(member => member === value)) {
    const allowed = config.enum.map(member => JSON.stringify(member)).join(', ');
    return `must be one of ${allowed}, but received ${shown(value)}.`;
  }
  return undefined;
}

/**
 * Validates the provided values against the declared inputs and applies defaults.
 *
 * An input is required unless it has a `default` or declares `required: false`. Only `undefined`
 * counts as absent, so `0`, `false` and `''` are real values. Names are looked up with
 * `Object.hasOwn`, so a name such as `constructor` never matches a prototype member.
 *
 * @param declared - The workflow's validated `inputs` block.
 * @param provided - The caller's values. `undefined` means nothing was provided.
 * @returns The resolved inputs keyed by name. An absent optional input with no default is omitted.
 * @throws {CogniPipeError} WORKFLOW_INPUT_INVALID listing every problem at once, with
 *   `context.problems` holding an {@link InputProblem} for each.
 *
 * @example
 * ```typescript
 * resolveWorkflowInputs(
 *   { repo: { type: 'string' }, dryRun: { type: 'boolean', default: false } },
 *   { repo: 'acme/api' },
 * );
 * // → { repo: 'acme/api', dryRun: false }
 * ```
 */
export function resolveWorkflowInputs(
  declared: Record<string, WorkflowInputConfig>,
  provided: Record<string, unknown> | undefined,
): Record<string, string | number | boolean> {
  // `initial.inputs` is untyped at runtime, so reject anything that is not a name/value object.
  if (provided !== undefined && typeName(provided) !== 'object') {
    const reason = `Inputs must be an object that maps input names to values, but received ${typeName(provided)}.`;
    throw invalidInputs([{ name: 'inputs', reason }]);
  }

  const values = provided ?? {};
  const problems: InputProblem[] = [];
  const names = Object.keys(declared).map(name => `"${safeName(name)}"`);
  const declaredList = names.length > 0 ? names.join(', ') : '(none)';

  for (const name of Object.keys(values)) {
    if (!Object.hasOwn(declared, name)) {
      problems.push({
        name: safeName(name),
        reason: `Input "${safeName(name)}" is not declared in this workflow. Declared inputs: ${declaredList}.`,
      });
    }
  }

  const resolved: Array<[string, string | number | boolean]> = [];
  for (const [name, config] of Object.entries(declared)) {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value === undefined) {
      if (config.default !== undefined) {
        resolved.push([name, config.default]);
      } else if (config.required !== false) {
        problems.push({
          name: safeName(name),
          reason: `Input "${safeName(name)}" is required but was not provided.`,
        });
      }
      continue;
    }

    const problem = problemWith(value, config);
    if (problem !== undefined) {
      problems.push({ name: safeName(name), reason: `Input "${safeName(name)}" ${problem}` });
      continue;
    }
    // problemWith() has checked that the value has the declared primitive type.
    resolved.push([name, value as string | number | boolean]);
  }

  if (problems.length > 0) {
    throw invalidInputs(problems);
  }
  // fromEntries defines own properties, so no input name can touch the prototype.
  return Object.fromEntries(resolved);
}
