/**
 * @module schemas
 *
 * Zod schemas that mirror the workflow types in `@cognipipe/types`.
 * Used by {@link WorkflowValidator} to validate raw unknown input before execution.
 * Exported so downstream contributors can compose them in their own validators.
 *
 * Messages deliberately omit a final period: WorkflowValidator appends it after the message.
 */

import { z } from 'zod';
import { describeReceived, excerpt } from '../errors/redaction.js';

/** Allowed step names: lowercase, starting with a letter. */
const STEP_NAME_PATTERN = /^[a-z][a-z0-9-_]*$/;

/**
 * Allowed output names: a letter or underscore, then letters, digits, underscores or hyphens.
 * `__proto__` is reserved because it cannot be used as an ordinary object key.
 */
const OUTPUT_NAME_PATTERN = /^(?!__proto__$)[A-Za-z_][A-Za-z0-9_-]*$/;

/**
 * Allowed input names: a letter or underscore, then letters, digits or underscores.
 * `__proto__` is reserved because it cannot be used as an ordinary object key.
 */
const INPUT_NAME_PATTERN = /^(?!__proto__$)[A-Za-z_][A-Za-z0-9_]*$/;

/** A plain context path: no surrounding whitespace and no `{{` or `}}`. */
const CONTEXT_PATH_PATTERN = /^(?![\s\S]*(\{\{|\}\}))\S([\s\S]*\S)?$/;

/**
 * Zod schema for RetryConfig.
 * Mirrors the RetryConfig interface in @cognipipe/types.
 */
export const RetryConfigSchema = z.object(
  {
    attempts: z
      .number({ error: 'Step retry attempts must be a number' })
      .int({ error: 'Step retry attempts must be an integer' })
      .min(1, 'Step retry attempts must be at least 1 and at most 10')
      .max(10, 'Step retry attempts must be at least 1 and at most 10')
      .describe(
        'Maximum number of times the step is executed, including the first attempt (minimum 1, maximum 10). A value of 1 means no retries.',
      ),
    delayMs: z
      .number({ error: 'Step retry delay must be a number' })
      .int({ error: 'Step retry delay must be an integer' })
      .min(0, 'Step retry delay must be at least 0')
      .describe(
        'Delay in milliseconds before the first retry (minimum 0). With exponential back-off the delay doubles on each further retry.',
      ),
    backoff: z
      .enum(['linear', 'exponential'], 'Step retry backoff mode must be linear or exponential')
      .optional()
      .describe(
        "Retry back-off strategy: 'exponential' doubles the delay after each retry, 'linear' (or omitting it) keeps the delay constant.",
      ),
    onUnknownOutcome: z
      .enum(['retry', 'stop'], 'Step retry onUnknownOutcome must be retry or stop')
      .optional()
      .describe(
        "What to do when a failed attempt reports that the write may already have taken effect (a node reports this with context.outcomeUnknown: true): 'retry' (the default) retries as usual, 'stop' ends the retries for this run. It does not undo the write or stop a later run, so check the target before re-running. Recommended for non-idempotent writes such as messages, comments and POST requests.",
      ),
  },
  { error: 'Step "retry" must be an object with "attempts" and "delayMs"' },
);

/**
 * Zod schema for StepConfig.
 * Mirrors the StepConfig interface in @cognipipe/types.
 * Field names match the workflow YAML format: `name` and `uses`.
 */
export const StepConfigSchema = z.object(
  {
    name: z
      .string({ error: 'Step name must be a string' })
      .min(
        1,
        'Step name must not be empty. Use lowercase letters, digits, hyphens or underscores, starting with a letter (e.g. "fetch-data")',
      )
      .regex(
        STEP_NAME_PATTERN,
        'Step name must be lowercase, start with a letter, and contain only letters, numbers, hyphens, or underscores',
      )
      .describe(
        "Unique identifier for this step within the workflow. Later steps use it to read this step's output.",
      ),
    uses: z
      .string({ error: 'Step "uses" must be a package name string, e.g. "@cognipipe/node-http"' })
      .min(1, 'Step "uses" field must be a non-empty package name, e.g. "@cognipipe/node-http"')
      .describe(
        'The fully-qualified node type to execute, e.g. "@cognipipe/node-http". It must be a registered node.',
      ),
    config: z
      .record(z.string(), z.unknown(), {
        error: 'Step "config" must be an object of key-value pairs',
      })
      .default({})
      .describe(
        "Node-specific configuration object passed directly to the node's execute() method.",
      ),
    dependsOn: z
      .array(z.string({ error: 'Step dependsOn entries must be strings' }), {
        error: 'Step dependsOn must be an array of strings',
      })
      .optional()
      .describe(
        'Names of steps that must finish before this step runs. The step normally runs only if they succeeded, but a dependency that fails with continueOnError: true also lets it run. Steps without dependsOn may run in parallel.',
      ),
    continueOnError: z
      .boolean({ error: 'Step "continueOnError" must be a boolean (true or false)' })
      .optional()
      .describe('When true, the workflow continues even if this step fails. Defaults to false.'),
    retry: RetryConfigSchema.optional().describe(
      'Retry policy for this step. When omitted, the step is attempted exactly once with no retries.',
    ),
  },
  { error: 'Each step must be an object with a "name" and a "uses" field' },
);

/**
 * Zod schema for WorkflowInputConfig, one entry of the `inputs` block.
 * Mirrors the WorkflowInputConfig interface in @cognipipe/types, and rejects a `default` or `enum`
 * member of the wrong type, an `enum` on a boolean, a `default` outside the `enum`, and
 * `required: true` together with a `default`.
 *
 * @example
 * ```typescript
 * WorkflowInputSchema.parse({ type: 'string', enum: ['#ops', '#dev'], default: '#dev' });
 * ```
 */
export const WorkflowInputSchema = z
  .object(
    {
      type: z
        .enum(['string', 'number', 'boolean'], 'Input "type" must be string, number or boolean')
        .describe('Type of the value callers supply. The engine never coerces it.'),
      description: z
        .string({ error: 'Input "description" must be a string' })
        .optional()
        .describe('Human-readable description of this input.'),
      default: z
        .union([z.string(), z.number(), z.boolean()], {
          error: 'Input "default" must be a string, a finite number or a boolean',
        })
        .optional()
        .describe(
          'Value used when the caller supplies none. Must match "type". Makes the input optional.',
        ),
      required: z
        .boolean({ error: 'Input "required" must be a boolean (true or false)' })
        .optional()
        .describe(
          'Inputs are required unless they have a default. Set false to make one without a default optional.',
        ),
      enum: z
        .array(
          z.union([z.string(), z.number()], {
            error: 'Input "enum" members must be strings or finite numbers',
          }),
          { error: 'Input "enum" must be an array of strings or numbers' },
        )
        .min(1, 'Input "enum" must list at least one allowed value')
        .optional()
        .describe('Allowed values, for string and number inputs. Every member must match "type".'),
    },
    { error: 'Each input must be an object with a "type"' },
  )
  .superRefine((input, ctx) => {
    const reject = (path: (string | number)[], message: string): void => {
      ctx.addIssue({ code: 'custom', path, message });
    };

    if (input.default !== undefined && typeof input.default !== input.type) {
      reject(
        ['default'],
        `Input "default" must be a ${input.type} to match "type". Change the default or the type`,
      );
    }
    if (input.required === true && input.default !== undefined) {
      reject(
        ['required'],
        'Input cannot have both "required: true" and a "default". Remove one of them',
      );
    }
    if (input.enum === undefined) {
      return;
    }
    if (input.type === 'boolean') {
      reject(
        ['enum'],
        'Input "enum" is only allowed on string or number inputs. Remove the enum or change the type',
      );
      return;
    }
    input.enum.forEach((member, index) => {
      if (typeof member !== input.type) {
        reject(['enum', index], `Input "enum" members must all be of type ${input.type}`);
      }
    });
    if (
      typeof input.default === input.type &&
      !input.enum.some(member => member === input.default)
    ) {
      reject(['default'], 'Input "default" must be one of the values in "enum"');
    }
  });

/**
 * Zod schema for WorkflowOutputConfig, one entry of the `outputs` block.
 * Mirrors the WorkflowOutputConfig interface in @cognipipe/types.
 *
 * @example
 * ```typescript
 * WorkflowOutputSchema.parse({ from: 'steps.fetch-story.output.body.url', default: 'unknown' });
 * ```
 */
export const WorkflowOutputSchema = z.object(
  {
    from: z
      .string({
        error: 'Output "from" must be a context path string, e.g. "steps.fetch-data.output"',
      })
      .min(1, 'Output "from" must be a non-empty context path, e.g. "steps.fetch-data.output"')
      .regex(
        CONTEXT_PATH_PATTERN,
        'Output "from" must be a plain context path without {{ }} or surrounding spaces, e.g. "steps.fetch-data.output"',
      )
      .describe(
        'Context path to read, e.g. "steps.write-blurb.output.content". The root may be steps, trigger or any seeded key. This is a plain path, not a {{ }} template.',
      ),
    default: z
      .unknown()
      .optional()
      .describe(
        'Value used when the path resolves to nothing (undefined or null). Any JSON value. Omit it to make an unresolved output fail the run.',
      ),
    description: z
      .string({ error: 'Output "description" must be a string' })
      .optional()
      .describe('Human-readable description of this output.'),
  },
  { error: 'Each output must be an object with a "from" path' },
);

/**
 * Zod schema for WorkflowConfig.
 * The top-level schema used by WorkflowValidator to validate raw parsed YAML.
 *
 * Enforces structural validity via Zod, and cross-step referential integrity
 * via `.superRefine()`:
 * - Step names must be unique within the workflow.
 * - Any step listed in `dependsOn` must be defined somewhere in the workflow steps.
 * - Any output whose `from` has the root `steps` must name a defined step as `steps.<name>`.
 */
export const WorkflowConfigSchema = z
  .object(
    {
      name: z
        .string({ error: 'Workflow "name" must be a string, e.g. "my-workflow"' })
        .min(1, 'Workflow "name" must be a non-empty string')
        .describe('Human-readable name of the workflow. Used in logs and error messages.'),
      version: z
        .string({ error: 'Workflow "version" must be a string, e.g. "1.0.0"' })
        .regex(/^\d+\.\d+\.\d+$/, 'Workflow "version" must follow semver (e.g. "1.0.0")')
        .describe('Semantic version of the workflow, in MAJOR.MINOR.PATCH form (e.g. "1.0.0").'),
      description: z
        .string({ error: 'Workflow "description" must be a string' })
        .optional()
        .describe('Optional human-readable description of what the workflow does.'),
      inputs: z
        .preprocess(
          (value, ctx) => {
            // z.record() silently skips an own "__proto__" key, so reject it before parsing.
            if (value !== null && typeof value === 'object' && Object.hasOwn(value, '__proto__')) {
              ctx.addIssue({
                code: 'custom',
                path: ['__proto__'],
                message: 'Input name "__proto__" is reserved. Rename the input',
              });
              return z.NEVER;
            }
            return value;
          },
          z.record(z.string().regex(INPUT_NAME_PATTERN), WorkflowInputSchema, {
            error: issue =>
              issue.code === 'invalid_key'
                ? 'Input names must start with a letter or underscore, and contain only letters, numbers, or underscores'
                : 'Workflow "inputs" must be an object that maps input names to { type } entries',
          }),
        )
        .optional()
        .describe(
          'Declared parameters, keyed by input name. They are validated before the first step runs, and steps read them as {{ inputs.<name> }}.',
        ),
      steps: z
        .array(StepConfigSchema, { error: 'Workflow "steps" must be an array of step objects' })
        .min(1, 'Workflow must have at least one step')
        .describe(
          'Ordered list of execution steps. Steps may declare dependsOn to express dependencies and enable parallel execution.',
        ),
      outputs: z
        .preprocess(
          (value, ctx) => {
            // z.record() silently skips an own "__proto__" key, so reject it before parsing.
            if (value !== null && typeof value === 'object' && Object.hasOwn(value, '__proto__')) {
              ctx.addIssue({
                code: 'custom',
                path: ['__proto__'],
                message: 'Output name "__proto__" is reserved. Rename the output',
              });
              return z.NEVER;
            }
            return value;
          },
          z.record(z.string().regex(OUTPUT_NAME_PATTERN), WorkflowOutputSchema, {
            error: issue =>
              issue.code === 'invalid_key'
                ? 'Output names must start with a letter or underscore, and contain only letters, numbers, hyphens, or underscores'
                : 'Workflow "outputs" must be an object that maps output names to { from } entries',
          }),
        )
        .optional()
        .describe(
          'Named results of the run, keyed by output name. Each is read from the finished run and returned to the caller.',
        ),
    },
    { error: 'A workflow must be an object with "name", "version" and "steps"' },
  )
  .superRefine((workflow, ctx) => {
    const names = new Set<string>();
    workflow.steps.forEach((step, index) => {
      if (names.has(step.name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'name'],
          message: `Duplicate step name "${excerpt(step.name)}". Step names must be unique within a workflow, so rename one of the duplicates`,
        });
      }
      names.add(step.name);
    });
    workflow.steps.forEach((step, index) => {
      step.dependsOn?.forEach((dep, depIndex) => {
        if (!names.has(dep)) {
          ctx.addIssue({
            code: 'custom',
            path: ['steps', index, 'dependsOn', depIndex],
            message: `Step "${excerpt(step.name)}" depends on "${String(describeReceived(dep))}" which is not defined in this workflow. Add a step with that name or fix the dependsOn entry`,
          });
        }
      });
    });
    Object.entries(workflow.outputs ?? {}).forEach(([outputName, output]) => {
      // Same separators as the resolver, so "steps[0]" is also recognised as reading "steps".
      const [root] = output.from.split(/[.[\]]/, 1);
      if (root !== 'steps' || output.from === 'steps') {
        return;
      }
      if (!output.from.startsWith('steps.')) {
        ctx.addIssue({
          code: 'custom',
          path: ['outputs', outputName, 'from'],
          message: `Output "${excerpt(outputName)}" must name a step as "steps.<step-name>", not with a bracket after "steps"`,
        });
        return;
      }
      // The step name is the segment after "steps.", using the interpolation separators.
      const stepName = output.from.slice('steps.'.length).replace(/[.[\]].*$/s, '');
      if (!names.has(stepName)) {
        // Anything that is not a valid step name may be a URL or a secret, so it is not echoed.
        const shown = STEP_NAME_PATTERN.test(stepName)
          ? excerpt(stepName)
          : '<not a valid step name>';
        ctx.addIssue({
          code: 'custom',
          path: ['outputs', outputName, 'from'],
          message: `Output "${excerpt(outputName)}" reads from step "${shown}" which is not defined in this workflow`,
        });
      }
    });
  });
