/**
 * @module schemas
 *
 * Zod schemas that mirror the workflow types in `@cognipipe/types`.
 * Used by {@link WorkflowValidator} to validate raw unknown input before execution.
 * Exported so downstream contributors can compose them in their own validators.
 */

import { z } from 'zod';

/**
 * Zod schema for RetryConfig.
 * Mirrors the RetryConfig interface in @cognipipe/types.
 */
export const RetryConfigSchema = z.object({
  attempts: z
    .number()
    .int()
    .min(1)
    .max(10)
    .describe(
      'Maximum number of executions for this step, including the initial execution. Must be between 1 and 10.',
    ),
  delayMs: z
    .number()
    .int()
    .min(0)
    .describe('Delay in milliseconds before each retry. Must be zero or greater.'),
  backoff: z
    .enum(['linear', 'exponential'])
    .optional()
    .describe(
      'Retry delay strategy: linear uses a constant delay; exponential doubles the delay. Defaults to a constant delay when omitted.',
    ),
});

/**
 * Zod schema for StepConfig.
 * Mirrors the StepConfig interface in @cognipipe/types.
 * Field names match the workflow YAML format: `name` and `uses`.
 */
export const StepConfigSchema = z.object({
  name: z
    .string()
    .min(1)
    .regex(
      /^[a-z][a-z0-9-_]*$/,
      'Step name must be lowercase, start with a letter, and contain only letters, numbers, hyphens, or underscores',
    )
    .describe(
      'Unique step identifier. Use lowercase letters, numbers, hyphens, and underscores; the first character must be a letter.',
    ),
  uses: z
    .string()
    .min(1, 'Step "uses" field must be a non-empty package name, e.g. "@cognipipe/node-http"')
    .describe('Fully qualified node package name to execute, such as @cognipipe/node-http.'),
  config: z
    .record(z.string(), z.unknown())
    .default({})
    .describe(
      'Node-specific configuration passed to the node. Omit this field when the node uses its defaults.',
    ),
  dependsOn: z
    .array(z.string())
    .optional()
    .describe(
      'Names of steps that must complete before this step can run. A successful result is not required when the dependency has continueOnError: true.',
    ),
  continueOnError: z
    .boolean()
    .optional()
    .describe('When true, the workflow continues if this step fails. Defaults to false.'),
  retry: RetryConfigSchema.optional().describe(
    'Optional retry policy applied when this step fails.',
  ),
});

/**
 * Zod schema for WorkflowConfig.
 * The top-level schema used by WorkflowValidator to validate raw parsed YAML.
 *
 * Enforces structural validity via Zod, and cross-step referential integrity
 * via `.superRefine()`:
 * - Step names must be unique within the workflow.
 * - Any step listed in `dependsOn` must be defined somewhere in the workflow steps.
 */
export const WorkflowConfigSchema = z
  .object({
    name: z
      .string()
      .min(1, 'Workflow "name" must be a non-empty string')
      .describe('Human-readable workflow name used in logs and error messages.'),
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/, 'Workflow "version" must follow semver (e.g. "1.0.0")')
      .describe('Workflow format version in semantic version form, for example 1.0.0.'),
    description: z.string().optional().describe('Optional explanation of what the workflow does.'),
    steps: z
      .array(StepConfigSchema)
      .min(1, 'Workflow must have at least one step')
      .describe(
        'Ordered list of workflow steps. Steps may declare dependsOn to enable dependency-aware execution.',
      ),
  })
  .superRefine((workflow, ctx) => {
    const names = new Set<string>();
    workflow.steps.forEach((step, index) => {
      if (names.has(step.name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['steps', index, 'name'],
          message: `Duplicate step name "${step.name}". Step names must be unique within a workflow`,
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
            message: `Step "${step.name}" depends on "${dep}" which is not defined in this workflow`,
          });
        }
      });
    });
  });
