/**
 * @module workflow.types
 *
 * Defines the top-level structural types for CogniPipe workflow configuration.
 * These types represent the parsed and validated shape of a `workflow.yaml` file
 * and are consumed primarily by `@cognipipe/core` during parsing and execution.
 */

/**
 * One named, publicly exposed result of a workflow run, declared under `outputs:`.
 *
 * @example
 * ```typescript
 * const summary: WorkflowOutputConfig = {
 *   from: 'steps.write-blurb.output.content',
 *   description: 'The generated blurb',
 * };
 * ```
 */
export interface WorkflowOutputConfig {
  /**
   * Context path, e.g. `'steps.write-blurb.output.content'`. The root may be `steps`, `trigger`
   * or any other seeded context key. This is a plain path, not a `{{ }}` template.
   */
  from: string;
  /**
   * Value used when `from` resolves to `undefined` or `null`. Any JSON value.
   * Omit it to make an unresolved output fail the run.
   */
  default?: unknown;
  /** Human-readable description, for use by tooling. */
  description?: string;
}

/**
 * Top-level configuration object for a CogniPipe workflow.
 * This is the parsed and validated representation of a `workflow.yaml` file.
 * All fields have been type-checked before this type is used in the engine.
 *
 * @example
 * ```typescript
 * const config: WorkflowConfig = {
 *   name: 'daily-report',
 *   version: '1.0.0',
 *   description: 'Fetches data and posts a daily summary to Slack.',
 *   steps: [
 *     {
 *       name: 'fetch-data',
 *       uses: '@cognipipe/node-http',
 *       config: { url: 'https://api.example.com/data' },
 *     },
 *     {
 *       name: 'post-to-slack',
 *       uses: '@cognipipe/node-slack',
 *       config: { channel: '#reports' },
 *       dependsOn: ['fetch-data'],
 *     },
 *   ],
 * };
 * ```
 */
export interface WorkflowConfig {
  /** Human-readable name of the workflow. Used in logs and error messages. */
  name: string;
  /**
   * Semantic version of the workflow schema (e.g. `"1.0.0"`).
   * The engine rejects workflows whose major version is incompatible
   * with the installed engine version.
   */
  version: string;
  /** Optional human-readable description of what the workflow does. */
  description?: string;
  /**
   * Ordered list of execution steps. Steps may declare `dependsOn` to
   * express dependencies and enable parallel execution.
   */
  steps: StepConfig[];
  /**
   * Optional named results of a run, keyed by output name. Each one is resolved after the run's
   * steps have finished and returned on `ExecutionResult.outputs` (see `@cognipipe/core`).
   */
  outputs?: Record<string, WorkflowOutputConfig>;
}

/**
 * Configuration for a single step within a {@link WorkflowConfig}.
 * Each step maps to exactly one registered CogniPipe node and carries
 * all the information the engine needs to execute and wire it up.
 *
 * @example
 * ```typescript
 * const step: StepConfig = {
 *   name: 'fetch-user',
 *   uses: '@cognipipe/node-http',
 *   config: {
 *     url: 'https://api.example.com/users/1',
 *     method: 'GET',
 *   },
 *   dependsOn: ['auth-step'],
 *   continueOnError: false,
 *   retry: {  attempts: 3,  delayMs: 500, backoff: 'exponential' },
 * };
 * ```
 */
export interface StepConfig {
  /**
   * Unique identifier for this step within the workflow.
   * Used as the key under the reserved `steps` namespace, where each entry is a {@link StepResult}, within an {@link IExecutionContext}.
   */
  name: string;
  /**
   * The fully-qualified node type to execute, e.g. `'@cognipipe/node-http'`.
   * Must match a type registered in the NodeRegistry before workflow execution begins.
   */
  uses: string;
  /** Node-specific configuration object passed directly to the node's `execute()` method. */
  config: Record<string, unknown>;
  /**
   * Optional list of step names that must finish before this step runs. The step normally runs
   * only if they succeeded, but a dependency that fails with `continueOnError: true` also lets it run.
   * Steps without `dependsOn` (or with no blocking predecessors) may run in parallel.
   */
  dependsOn?: string[];
  /**
   * When `true`, the workflow continues even if this step throws or returns an error.
   * The failed step's result is NOT recorded in the {@link IExecutionContext}. Instead,
   * the error is captured in `WorkflowExecutor`'s `ExecutionResult.stepErrors`
   * (see `@cognipipe/core`). A downstream step that tries to interpolate the
   * failed step's output will throw INTERPOLATION_ERROR.
   * Defaults to `false`.
   */
  continueOnError?: boolean;
  /**
   * Optional retry policy for this step.
   * When omitted, the step is attempted exactly once with no retries.
   */
  retry?: RetryConfig;
}

/**
 * Retry policy applied to a single {@link StepConfig} on failure.
 * The validator ensures retry values fall within the supported range.
 */
export interface RetryConfig {
  /**
   * Maximum number of times the step is executed, including the first attempt.
   * Minimum 1, maximum 10. A value of 1 means no retries.
   */
  attempts: number;

  /**
   * Delay in milliseconds before the first retry. Minimum 0.
   * With exponential back-off the delay doubles on each further retry.
   */
  delayMs: number;

  /**
   * Retry back-off strategy: `'exponential'` doubles the delay after each retry; `'linear'`
   * (or omitting it) keeps the delay constant.
   */
  backoff?: 'linear' | 'exponential';

  /**
   * What to do when a failed attempt reports `context.outcomeUnknown === true`: the write may
   * already have taken effect. `'retry'` (the default) retries as usual; `'stop'` ends the retries
   * for this run. It does not undo the write or stop a later run, so check the target before
   * re-running. Recommended for non-idempotent writes such as messages, comments and POST
   * requests.
   */
  onUnknownOutcome?: 'retry' | 'stop';
}
