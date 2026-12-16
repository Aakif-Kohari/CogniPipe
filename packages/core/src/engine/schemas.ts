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
    .number({ error: 'Step retry attempts must be a number' })
    .int({ error: 'Step retry attempts must be an integer' })
    .min(1, 'Step retry attempts must be at least 1 and at most 10')
    .max(10, 'Step retry attempts must be at least 1 and at most 10'),
  delayMs: z
    .number({ error: 'Step retry delay must be a number' })
    .int({ error: 'Step retry delay must be an integer' })
    .min(0, 'Step retry delay must be at least 0'),
  backoff: z
    .enum(['linear', 'exponential'], 'Step retry backoff mode must be linear or exponential')
    .optional(),
  onUnknownOutcome: z
    .enum(['retry', 'stop'], 'Step retry onUnknownOutcome must be retry or stop')
    .optional(),
});

/**
 * Zod schema for StepConfig.
 * Mirrors the StepConfig interface in @cognipipe/types.
 * Field names match the workflow YAML format: `name` and `uses`.
 */
export const StepConfigSchema = z.object({
  name: z
    .string({ error: 'Step name must be a string' })
    .min(
      1,
      'Step name must not be empty. Use lowercase letters, digits, hyphens or underscores, starting with a letter (e.g. "fetch-data")',
    )
    .regex(
      /^[a-z][a-z0-9-_]*$/,
      'Step name must be lowercase, start with a letter, and contain only letters, numbers, hyphens, or underscores',
    ),
  uses: z
    .string()
    .min(1, 'Step "uses" field must be a non-empty package name, e.g. "@cognipipe/node-http"'),
  config: z.record(z.string(), z.unknown()).default({}),
  dependsOn: z
    .array(z.string({ error: 'Step dependsOn entries must be strings' }), {
      error: 'Step dependsOn must be an array of strings',
    })
    .optional(),
  continueOnError: z.boolean().optional(),
  retry: RetryConfigSchema.optional(),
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
    name: z.string().min(1, 'Workflow "name" must be a non-empty string'),
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/, 'Workflow "version" must follow semver (e.g. "1.0.0")'),
    description: z.string().optional(),
    steps: z.array(StepConfigSchema).min(1, 'Workflow must have at least one step'),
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
