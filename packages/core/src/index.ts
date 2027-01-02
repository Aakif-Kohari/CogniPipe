/**
 * Public entry point for the `@cognipipe/core` package — the CogniPipe workflow
 * execution engine. All stable public APIs are re-exported from this module.
 *
 * Consumers should import directly from this package:
 * ```typescript
 * import { CogniPipeError, COGNIPIPE_ERROR_CODES, isCogniPipeError } from '@cognipipe/core';
 * import { WorkflowValidator, WorkflowConfigSchema } from '@cognipipe/core';
 * import { getWorkflowJsonSchema } from '@cognipipe/core';
 * import { ExecutionContext, resolveTemplate, resolveDotPath } from '@cognipipe/core';
 * import { resolveContextPath, WorkflowOutputSchema } from '@cognipipe/core';
 * import { resolveWorkflowInputs, WorkflowInputSchema } from '@cognipipe/core';
 * import { WorkflowParser, SUPPORTED_EXTENSIONS } from '@cognipipe/core';
 * import { NodeRegistry } from '@cognipipe/core';
 * import { WorkflowExecutor } from '@cognipipe/core';
 * import { detectCycles } from '@cognipipe/core';
 * import { WorkflowScheduler, parseCron, nextCronRun } from '@cognipipe/core';
 * import { boundedErrorText, describeReceived, sanitizeCause } from '@cognipipe/core';
 * ```
 *
 * Modules re-exported here:
 * - `errors/CogniPipeError`  — {@link CogniPipeError}, {@link CogniPipeErrorOptions}, {@link isCogniPipeError}
 * - `errors/errorCodes`      — {@link COGNIPIPE_ERROR_CODES}, {@link CogniPipeErrorCode}
 * - `errors/redaction`       — {@link excerpt}, {@link redactSecrets}, {@link boundedErrorText},
 *   {@link describeReceived}, {@link sanitizeCause}, {@link MAX_RECEIVED_STRING_CHARS}, {@link MAX_ERROR_TEXT_CHARS}
 * - `errors/outcomeUnknown` — {@link isOutcomeUnknown}, {@link OUTCOME_UNKNOWN_CONTEXT_KEY}
 * - `engine/WorkflowValidator` — {@link WorkflowValidator}
 * - `engine/schemas`         — {@link WorkflowConfigSchema}, {@link StepConfigSchema}, {@link RetryConfigSchema},
 *   {@link WorkflowInputSchema}, {@link WorkflowOutputSchema}
 * - `engine/inputs`          — {@link resolveWorkflowInputs}, {@link InputProblem}
 * - `engine/workflowJsonSchema` — {@link getWorkflowJsonSchema}
 * - `engine/WorkflowParser`  — {@link WorkflowParser}, {@link SUPPORTED_EXTENSIONS}, {@link SupportedExtension}
 * - `engine/ExecutionContext` — {@link ExecutionContext}
 * - `engine/interpolation`    — {@link resolveTemplate}, {@link resolveDotPath}, {@link resolveContextPath}
 * - `engine/NodeRegistry`     — {@link NodeRegistry}, {@link NodeConstructor}
 * - `engine/WorkflowExecutor` — {@link WorkflowExecutor} (incl. live `on()` / `off()` step events), {@link ExecutionResult}, {@link StepError}
 * - `engine/dag`              — {@link detectCycles}
 * - `engine/cron`             — {@link parseCron}, {@link nextCronRun}, {@link ParsedCron}, {@link SchedulerTimezone}
 * - `engine/WorkflowScheduler` — {@link WorkflowScheduler}, {@link ScheduledJob}, {@link ScheduleOptions}, {@link ScheduledRunInfo}
 *
 * @example
 * ```typescript
 * // Workflow outputs: declare `outputs:` in the workflow, then read the raw values by name.
 * const config = new WorkflowValidator().validate(await new WorkflowParser().parseFile(path));
 * const { outputs } = await new WorkflowExecutor(registry).run(config);
 * console.log(outputs['summary']);
 * ```
 *
 * @module @cognipipe/core
 */
export { CogniPipeError, isCogniPipeError } from './errors/CogniPipeError.js';
export type { CogniPipeErrorOptions } from './errors/CogniPipeError.js';
export { COGNIPIPE_ERROR_CODES } from './errors/errorCodes.js';
export type { CogniPipeErrorCode } from './errors/errorCodes.js';
export {
  MAX_RECEIVED_STRING_CHARS,
  MAX_ERROR_TEXT_CHARS,
  excerpt,
  redactSecrets,
  boundedErrorText,
  describeReceived,
  sanitizeCause,
} from './errors/redaction.js';
export {
  OUTCOME_UNKNOWN_CONTEXT_KEY,
  isOutcomeUnknown,
  isPreSendFailure,
} from './errors/outcomeUnknown.js';
export { WorkflowValidator } from './engine/WorkflowValidator.js';
export {
  WorkflowConfigSchema,
  StepConfigSchema,
  RetryConfigSchema,
  WorkflowInputSchema,
  WorkflowOutputSchema,
} from './engine/schemas.js';
export { resolveWorkflowInputs } from './engine/inputs.js';
export type { InputProblem } from './engine/inputs.js';
export { getWorkflowJsonSchema } from './engine/workflowJsonSchema.js';
export { ExecutionContext } from './engine/ExecutionContext.js';
export { resolveTemplate, resolveDotPath, resolveContextPath } from './engine/interpolation.js';
export { WorkflowParser, SUPPORTED_EXTENSIONS } from './engine/WorkflowParser.js';
export type { SupportedExtension } from './engine/WorkflowParser.js';
export { NodeRegistry } from './engine/NodeRegistry.js';
export type { NodeConstructor } from './engine/NodeRegistry.js';
export { WorkflowExecutor } from './engine/WorkflowExecutor.js';
export type { ExecutionResult, StepError } from './engine/WorkflowExecutor.js';
export { detectCycles } from './engine/dag.js';
export { parseCron, nextCronRun } from './engine/cron.js';
export type { ParsedCron, SchedulerTimezone } from './engine/cron.js';
export { WorkflowScheduler } from './engine/WorkflowScheduler.js';
export type {
  ScheduledJob,
  ScheduleOptions,
  ScheduledRunInfo,
} from './engine/WorkflowScheduler.js';
