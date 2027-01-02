/**
 * @module WorkflowExecutor
 *
 * Runs a validated WorkflowConfig using a DAG-based scheduler. For each step it
 * instantiates the node via NodeRegistry, resolves `{{ }}` expressions in the
 * step's config against ExecutionContext, calls the node's lifecycle hooks and
 * execute() method, and accumulates the step's output in the context under the
 * reserved `steps` namespace. Once the run has finished, any `outputs` the
 * workflow declares are read from the final context. When the workflow declares
 * `inputs`, they are validated before anything else and seeded under `inputs`.
 *
 * Steps with no unmet `dependsOn` entries run concurrently. A step becomes
 * eligible to run once every entry in its `dependsOn` array has completed —
 * successfully, or, if that dependency had `continueOnError: true`,
 * unsuccessfully. Cycle detection (`dag.ts`) runs as an upfront pass before
 * any step executes or any node is instantiated.
 *
 * Live execution events (`step:start`, `step:complete`, `step:error`) can be
 * observed through {@link WorkflowExecutor.on} and {@link WorkflowExecutor.off}.
 * Events are strictly observational: a listener failure is reported through
 * `process.emitWarning` and can never fail or alter a run, and async listeners
 * are never awaited.
 */

import type {
  WorkflowConfig,
  StepConfig,
  NodeConfig,
  NodeOutput,
  RetryConfig,
  StepResult,
  WorkflowOutputConfig,
  ExecutionEventMap,
  ExecutionEventName,
  ExecutionEventListener,
} from '@cognipipe/types';
import { randomUUID } from 'node:crypto';
import { ExecutionContext } from './ExecutionContext.js';
import { NodeRegistry } from './NodeRegistry.js';
import { detectCycles } from './dag.js';
import { resolveWorkflowInputs } from './inputs.js';
import { resolveContextPath } from './interpolation.js';
import { CogniPipeError } from '../errors/CogniPipeError.js';
import { COGNIPIPE_ERROR_CODES } from '../errors/errorCodes.js';
import { isOutcomeUnknown } from '../errors/outcomeUnknown.js';
import {
  describeReceived,
  excerpt,
  MAX_ERROR_TEXT_CHARS,
  sanitizeCause,
} from '../errors/redaction.js';

/** True when the failure says it must not be attempted again (e.g. an over-long Retry-After). */
function isNotRetryable(err: unknown): boolean {
  return err instanceof CogniPipeError && err.context?.['retryable'] === false;
}

/** Redacted (URL credentials) and bounded (80 characters) copy of a workflow-file string for a diagnostic. */
function safeText(value: string): string {
  return String(describeReceived(value));
}

/**
 * Details of a step that failed but was allowed to continue because
 * the step had `continueOnError: true`.
 */
export interface StepError {
  /** The `name` of the step that failed. */
  stepName: string;
  /** The error thrown while running the step (config interpolation, beforeExecute(), or execute()). */
  error: CogniPipeError | Error;
  /**
   * Present (and `true`) only when the node reported `context.outcomeUnknown === true`: the
   * write may have succeeded on the other side, so re-running the step can duplicate it.
   */
  outcomeUnknown?: true;
}

/**
 * The structured output of a completed workflow run.
 */
export interface ExecutionResult {
  /** The final ExecutionContext after all steps have run. */
  context: ExecutionContext;
  /**
   * Errors from steps that failed but had `continueOnError: true`.
   * Empty array when all steps succeeded.
   */
  stepErrors: StepError[];
  /**
   * Identifier of this `run()` call (a UUID). Identical to the `runId` on every
   * execution event the run emitted, so overlapping runs can be told apart.
   */
  runId: string;
  /**
   * Resolved workflow outputs, keyed by output name. `{}` when the workflow declares none.
   * Values are raw (numbers stay numbers, objects stay objects), not stringified.
   */
  outputs: Record<string, unknown>;
}

/**
 * A step's completion signal in the DAG scheduler. Every step gets one of
 * these, created up front (see `run()`), independent of when its own
 * dependencies resolve. `resolve()` is called once the step finishes
 * (successfully, or unsuccessfully with `continueOnError: true`); `reject()`
 * is called if the step — or one of its own transitive dependencies — fails
 * fatally, so nothing downstream of it ever starts.
 */
interface StepCompletion {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

/**
 * Recursively walks a config object and calls `ctx.interpolate()` on every
 * string value. Arrays are walked element by element and plain objects are
 * traversed; every other non-string value (numbers, booleans, Dates, Maps,
 * class instances, ...) is passed through unchanged, by reference.
 *
 * Implemented as a module-level function (not a class method) because it has
 * no dependency on WorkflowExecutor instance state.
 *
 * @param config - The step's raw config object (may contain `{{ }}` tokens).
 * @param ctx - The ExecutionContext to resolve expressions against.
 * @returns A new config object with every string leaf interpolated.
 * @throws {CogniPipeError} INTERPOLATION_ERROR if any `{{ }}` expression
 *   cannot be resolved (propagates from `ctx.interpolate()`).
 */
function interpolateConfig(config: NodeConfig, ctx: ExecutionContext): NodeConfig {
  return interpolateValue(config, ctx) as NodeConfig;
}

/**
 * True only for `{}` literals and `Object.create(null)` objects, the only
 * objects the config walk recurses into. Realm-safe: plain objects from another
 * realm still pass, while Dates, Maps and instances of ordinary classes fail.
 * Heuristic: an object whose prototype itself has a null prototype (such as an
 * instance of a `class extends null`) is treated as plain.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/**
 * Recursive helper for {@link interpolateConfig}. Operates on `unknown`
 * because array elements and nested object values are not known to be
 * `NodeConfig` themselves — only the top-level call is.
 */
function interpolateValue(value: unknown, ctx: ExecutionContext): unknown {
  if (typeof value === 'string') {
    return ctx.interpolate(value);
  }

  if (Array.isArray(value)) {
    return value.map(item => interpolateValue(item, ctx));
  }

  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, nestedValue] of Object.entries(value)) {
      result[key] = interpolateValue(nestedValue, ctx);
    }
    return result;
  }

  // Numbers, booleans, null, undefined, Dates, Maps and other non-plain objects: pass through unchanged.
  return value;
}

/**
 * Resolves after `ms` milliseconds. Placed at module level (not a class
 * method) so tests can spy on it or use `jest.useFakeTimers()` to advance
 * time without waiting on real delays.
 *
 * @param ms - Milliseconds to wait before resolving.
 */
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** The longest delay setTimeout can hold. Node runs a longer one after 1 ms instead. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * Computes the delay in milliseconds before the next retry attempt.
 *
 * Implemented as a module-level function (not a class method) because it
 * has no dependency on WorkflowExecutor instance state.
 *
 * @param retry - The step's retry config. Callers pass `step.retry!` since
 *   this is only invoked once a retry has already been determined to apply.
 * @param attemptIndex - Zero-based index of the attempt that just FAILED
 *   (0 = first attempt failed, 1 = second attempt failed, ...).
 * @returns The delay in milliseconds before the next attempt.
 *   For `'linear'` (or omitted) backoff: a constant `retry.delayMs` every time.
 *   For `'exponential'` backoff: `retry.delayMs * 2 ** attemptIndex`.
 */
function computeBackoffDelay(retry: RetryConfig, attemptIndex: number): number {
  const base = retry.delayMs;
  // 'linear' or undefined is a constant delay.
  const delay = retry.backoff === 'exponential' ? base * Math.pow(2, attemptIndex) : base;
  // Without the cap, a very long wait would become an immediate retry.
  return Math.min(delay, MAX_TIMER_DELAY_MS);
}

/** Fixed text used when a thrown value cannot be turned into a message. */
const UNCONVERTIBLE_MESSAGE = 'a value that could not be converted to a string';

/**
 * Type guard for Error values that never throws: `instanceof` itself throws for a revoked
 * Proxy, and a thrown value can be anything a node (or listener) chooses to throw.
 */
function isError(value: unknown): value is Error {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

/**
 * Describes any thrown value as text without ever throwing: String() throws for values such
 * as Object.create(null), and an Error subclass can have a throwing or non-string `message`.
 * Used on failure paths where a second throw would skip a terminal event or replace the
 * real failure.
 */
function describeThrown(value: unknown): string {
  try {
    return String(isError(value) ? value.message : value);
  } catch {
    return UNCONVERTIBLE_MESSAGE;
  }
}

/** Returns `value` itself when it is an Error, otherwise a new Error describing it. Never throws. */
function toError(value: unknown): Error {
  return isError(value) ? value : new Error(describeThrown(value));
}

/**
 * Reads every declared workflow output from the final context. Only reads: never writes.
 *
 * @param declared - The workflow's `outputs` block, if any.
 * @param ctx - The ExecutionContext after every step has settled.
 * @param run - Reported on failure: the run's id, the steps that failed with
 *   `continueOnError`, and the steps whose write may have taken effect.
 * @returns The raw output values keyed by name; `{}` when none are declared.
 * @throws {CogniPipeError} WORKFLOW_OUTPUT_FAILED if a path resolves to `undefined` or `null`
 *   and the output has no `default`, or if reading the value throws.
 */
function resolveOutputs(
  declared: Record<string, WorkflowOutputConfig> | undefined,
  ctx: ExecutionContext,
  run: { runId: string; failedSteps: string[]; unknownSteps: string[] },
): Record<string, unknown> {
  const entries = Object.entries(declared ?? {}).map(([name, output]): [string, unknown] => {
    const failure = (reason: string, cause?: Error): CogniPipeError => {
      const outputName = safeText(name);
      const from = safeText(output.from);
      return new CogniPipeError(
        `Workflow output "${outputName}" could not be resolved: "${from}" ${reason} (run ${run.runId})`,
        {
          code: COGNIPIPE_ERROR_CODES.WORKFLOW_OUTPUT_FAILED,
          context: {
            outputName,
            from,
            runId: run.runId,
            ...(run.failedSteps.length > 0 && { failedSteps: run.failedSteps }),
            // The rejection replaces stepErrors, so carry uncertain writes over to the caller.
            ...(run.unknownSteps.length > 0 && {
              outcomeUnknown: true,
              outcomeUnknownSteps: run.unknownSteps,
            }),
          },
          cause,
        },
      );
    };

    let value: unknown;
    try {
      value = resolveContextPath(ctx, output.from);
    } catch (err) {
      // A getter on a step's output threw. A default does not hide this: the value is not missing.
      throw failure('threw while being read.', sanitizeCause(err));
    }
    if (value !== undefined && value !== null) {
      return [name, value];
    }
    if (output.default !== undefined) {
      // Copied so a caller that mutates the result cannot change the next run's default.
      return [name, globalThis.structuredClone(output.default)];
    }
    throw failure(
      'is missing or null. Check the path, and whether a continueOnError step it reads from failed. ' +
        'Add a "default" to the output if a missing value is acceptable.',
    );
  });
  // fromEntries defines own properties, so no output name can touch the prototype.
  return Object.fromEntries(entries);
}

/**
 * Runs a validated WorkflowConfig using a DAG-based scheduler.
 * For each step: instantiates the node, interpolates config, calls lifecycle hooks,
 * stores the output in context, and moves on once its dependents become ready.
 *
 * Progress can be observed live with {@link WorkflowExecutor.on} and
 * {@link WorkflowExecutor.off}: `step:start`, `step:complete` and `step:error`
 * events carry the payload types from `@cognipipe/types`. Events are strictly
 * observational — a listener can never fail or alter a run.
 *
 * @example
 * ```typescript
 * const registry = new NodeRegistry();
 * registry.register('@cognipipe/node-http', HttpNode);
 *
 * const parser = new WorkflowParser();
 * const validator = new WorkflowValidator();
 * const executor = new WorkflowExecutor(registry);
 *
 * const raw = await parser.parseFile('./workflow.yaml');
 * const config = validator.validate(raw);
 * const result = await executor.run(config);
 *
 * console.log(result.context.toJSON());
 * ```
 */
export class WorkflowExecutor {
  readonly #registry: NodeRegistry;

  /**
   * Registered event listeners, keyed by event name. A Set dedups listeners
   * ("the same function registered twice fires once") and preserves insertion
   * order ("listeners fire in registration order"). The stored listener type is
   * widened to the union of all payloads; the map key pins which payload a set
   * actually receives, so the widening in on()/off() is storage-only.
   */
  readonly #listeners = new Map<
    ExecutionEventName,
    Set<ExecutionEventListener<ExecutionEventName>>
  >();

  /**
   * @param registry - The NodeRegistry containing all node constructors needed
   *   by the workflow being executed.
   */
  constructor(registry: NodeRegistry) {
    this.#registry = registry;
  }

  /**
   * Registers a listener for a workflow execution event.
   *
   * Listeners are called synchronously at the emit point, in registration
   * order, from a snapshot of the listener set — unsubscribing inside a
   * listener does not skip the other listeners of that same emission.
   * Registering the same function twice for one event registers it once.
   *
   * A listener can never fail or alter the workflow: a synchronous throw or an
   * async rejection is caught and reported via
   * `process.emitWarning(message, 'CogniPipeListenerWarning')`, and `run()`
   * never awaits an async listener. Events from concurrently running steps
   * interleave, but each step's own events always arrive in order
   * (`step:start`, then exactly one of `step:complete` / `step:error`).
   * A synchronous listener runs inline at the emit point, so keep it fast.
   * Listeners are registered on the executor instance and receive events from
   * every `run()` of it: events from overlapping runs (for example two scheduled
   * jobs sharing one executor) interleave, and each payload's `runId` identifies
   * which run it belongs to.
   *
   * @param event - The event name to subscribe to.
   * @param listener - Callback receiving that event's typed payload.
   * @returns An unsubscribe function, equivalent to `off(event, listener)`.
   *   Calling it more than once is a no-op. If the same function is registered
   *   twice, both calls refer to one registration; the first unsubscribe removes it.
   *
   * @example
   * ```typescript
   * const executor = new WorkflowExecutor(registry);
   *
   * executor.on('step:start', event => {
   *   console.log(`[${event.workflowName}] ${event.stepName} started (${event.uses})`);
   * });
   * executor.on('step:complete', event => {
   *   console.log(`${event.stepName} done in ${event.durationMs}ms (retries: ${event.retryCount})`);
   * });
   * const unsubscribe = executor.on('step:error', event => {
   *   console.log(`${event.stepName} failed: ${event.error.message} (continued: ${event.continued})`);
   * });
   *
   * await executor.run(config);
   * unsubscribe();
   * ```
   */
  on<K extends ExecutionEventName>(event: K, listener: ExecutionEventListener<K>): () => void {
    let listeners = this.#listeners.get(event);
    if (listeners === undefined) {
      listeners = new Set();
      this.#listeners.set(event, listeners);
    }
    // Storage-only widening: the map key pins which payload this set receives.
    listeners.add(listener as ExecutionEventListener<ExecutionEventName>);
    let subscribed = true;
    return () => {
      if (!subscribed) {
        return;
      }
      subscribed = false;
      this.off(event, listener);
    };
  }

  /**
   * Removes a listener previously registered with {@link WorkflowExecutor.on}.
   * Removing a listener that was never registered (or was already removed) is a no-op.
   *
   * @param event - The event name the listener was registered under.
   * @param listener - The exact function reference that was passed to `on()`.
   *
   * @example
   * ```typescript
   * const onComplete = (event: StepCompleteEvent): void => {
   *   console.log(`${event.stepName} completed`);
   * };
   * executor.on('step:complete', onComplete);
   * executor.off('step:complete', onComplete);
   * ```
   */
  off<K extends ExecutionEventName>(event: K, listener: ExecutionEventListener<K>): void {
    // Same storage-only widening as in on().
    this.#listeners.get(event)?.delete(listener as ExecutionEventListener<ExecutionEventName>);
  }

  /**
   * Checks everything `run()` checks before executing a single step, without
   * running anything: every step's `uses` is registered and the `dependsOn`
   * graph has no cycle. `WorkflowScheduler.schedule()` calls this so a typo'd
   * node type fails when the job is armed rather than at its first fire.
   *
   * @param config - A validated WorkflowConfig.
   * @throws {CogniPipeError} NODE_NOT_REGISTERED if a step's `uses` is not registered.
   * @throws {CogniPipeError} CIRCULAR_DEPENDENCY if `dependsOn` contains a cycle.
   */
  assertRunnable(config: WorkflowConfig): void {
    // A default that cannot be copied must fail here, not after the steps have had side effects.
    for (const [name, output] of Object.entries(config.outputs ?? {})) {
      try {
        globalThis.structuredClone(output.default);
      } catch {
        const outputName = safeText(name);
        throw new CogniPipeError(
          `Workflow output "${outputName}" has a "default" that cannot be copied, such as a function or symbol. Use a plain JSON value.`,
          {
            code: COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR,
            context: { outputName },
          },
        );
      }
    }

    // Every step's `uses` must be registered BEFORE any step runs: a typo in a
    // later step must not leave earlier steps' side effects partially applied.
    for (const step of config.steps) {
      if (!this.#registry.has(step.uses)) {
        // The workflow file is untrusted: bound what is echoed so a huge `uses` cannot flood logs.
        const stepName = safeText(step.name);
        const uses = safeText(step.uses);
        throw new CogniPipeError(
          `Step "${stepName}" uses "${uses}", which is not registered in the NodeRegistry. ` +
            `Using the CLI? Install the package in the same project as cognipipe. ` +
            `Embedding the engine? Register it with registry.register('${uses}', YourNodeClass) before running the workflow.`,
          {
            code: COGNIPIPE_ERROR_CODES.NODE_NOT_REGISTERED,
            context: { stepName, uses },
          },
        );
      }
    }

    const cycles = detectCycles(config.steps);
    if (cycles.length > 0) {
      throw new CogniPipeError(
        `Workflow "${safeText(config.name)}" has a circular dependency: ${safeText(String(cycles[0]))}. Reorganize the dependsOn graph to eliminate the cycle.`,
        {
          code: COGNIPIPE_ERROR_CODES.CIRCULAR_DEPENDENCY,
          context: { cycles: cycles.map(safeText) },
        },
      );
    }
  }

  /**
   * Executes a validated workflow config using DAG-based parallel scheduling.
   * Steps with no unmet `dependsOn` entries run concurrently; a step waits for
   * every entry in its own `dependsOn` to complete before it starts.
   *
   * Emits `step:start`, `step:complete` and `step:error` events to any listeners
   * registered with {@link WorkflowExecutor.on} as the run progresses.
   *
   * @param config - A fully validated WorkflowConfig (output of WorkflowValidator.validate()).
   * @param initial - Optional seed data to pre-populate the ExecutionContext before
   *   the first step runs. Useful for injecting runtime values (e.g. trigger payload).
   *   When the workflow declares `inputs`, `initial.inputs` is validated and the context key
   *   `inputs` holds the result with defaults applied. Otherwise `initial` is used as it is.
   *   `{{ inputs.x }}` interpolates with `String()`, so a number or boolean used as an entire
   *   config value reaches the node as text.
   * @returns An ExecutionResult containing the final context, any step errors and the
   *   resolved workflow outputs.
   * @throws {CogniPipeError} WORKFLOW_INPUT_INVALID if the declared inputs are not satisfied.
   *   Checked first, before the node registration and cycle checks, so no node is instantiated.
   * @throws {CogniPipeError} NODE_NOT_REGISTERED if any step's `uses` is not in the registry.
   *   Thrown before any step executes, during the upfront node validation pass.
   * @throws {CogniPipeError} CIRCULAR_DEPENDENCY if the workflow contains a cyclic dependsOn graph.
   *   Thrown before any step executes or any node is instantiated.
   * @throws {CogniPipeError} STEP_EXECUTION_FAILED if a step throws and `continueOnError` is
   *   not true. Any step elsewhere in the graph still in flight is allowed to settle before
   *   this rejects, so a fatal failure in one branch never leaves an unrelated branch's
   *   context write half-applied.
   * @throws {CogniPipeError} WORKFLOW_OUTPUT_FAILED if a declared output cannot be resolved and
   *   has no `default`. Thrown after every step has run, so their side effects have happened.
   */
  async run(config: WorkflowConfig, initial?: Record<string, unknown>): Promise<ExecutionResult> {
    // Inputs are checked first: a bad invocation is reported even when a node package is missing.
    // `initial` is untyped seed data; resolveWorkflowInputs() checks the shape at runtime.
    const seed =
      config.inputs === undefined
        ? (initial ?? {})
        : {
            ...initial,
            inputs: resolveWorkflowInputs(
              config.inputs,
              initial?.['inputs'] as Record<string, unknown> | undefined,
            ),
          };

    // 1. Upfront validation: every step's `uses` must be registered BEFORE any
    // step runs. This is the most important correctness property of the
    // executor — a typo in a later step must not leave earlier steps' side
    // effects (e.g. an HTTP call, a Slack message) partially applied.
    // Registration + cycle checks, both upfront, before any node instantiation or scheduling.
    this.assertRunnable(config);

    // One identifier per run(), stamped on every event and returned in the result.
    const runId = randomUUID();

    // 2. Seed the context and prepare the accumulator for continueOnError failures.
    let ctx = new ExecutionContext(seed);
    const stepErrors: StepError[] = [];

    // Serializes ExecutionContext writes. `ExecutionContext.set()` returns a
    // brand-new instance rather than mutating in place, so two steps
    // finishing at (effectively) the same time could otherwise each read the
    // same prior `ctx`, compute their own next value from it, and overwrite
    // one another — a lost update, not a merge. Chaining every write onto
    // `writeQueue` forces them to apply one at a time, each reading whatever
    // the previous write in the queue left behind.
    let writeQueue: Promise<void> = Promise.resolve();
    const scheduleContextWrite = (
      stepName: string,
      result: StepResult,
    ): Promise<ExecutionContext> => {
      const nextQueue = writeQueue.then(() => {
        const rawPriorSteps = ctx.get('steps');
        const priorSteps =
          rawPriorSteps !== null &&
          typeof rawPriorSteps === 'object' &&
          !Array.isArray(rawPriorSteps)
            ? (rawPriorSteps as Record<string, unknown>)
            : {};
        ctx = ctx.set('steps', { ...priorSteps, [stepName]: result });
      });
      writeQueue = nextQueue;
      return nextQueue.then(() => ctx);
    };

    // 3. Create one completion signal per step, up front, for EVERY step
    // before any dependency logic is wired up below. This is what lets a
    // step's `dependsOn` name a step declared LATER in `config.steps` —
    // `dependsOn` refers to a step by name, not by array position, and
    // neither WorkflowValidator nor detectCycles requires declaration order
    // to match dependency order. Building this map lazily (inside the loop
    // that wires up dependencies) would make `completions.get(dep)` return
    // `undefined` for any dependency declared after its dependent.
    const completions = new Map<string, StepCompletion>();
    for (const step of config.steps) {
      let resolve!: () => void;
      let reject!: (err: unknown) => void;
      // The Promise executor callback runs synchronously, so `resolve` and
      // `reject` are always assigned before the constructor returns.
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      // A step's completion is only ever *read* by a dependent that names it
      // in `dependsOn`. A fatally-failing step with no dependents (the last
      // step in the array, or any independent branch) still calls reject()
      // on this promise, and with nothing subscribed to it that would
      // otherwise surface as an unhandled promise rejection — a Node-level
      // warning unrelated to this step's own, already-propagated failure.
      // This no-op handler only marks the promise "handled" for Node's
      // bookkeeping; it does not consume it — every other `.then()` /
      // `.catch()` attached to it below and in the dependents' `Promise.all`
      // still observes the same rejection independently.
      promise.catch(() => {});
      completions.set(step.name, { promise, resolve, reject });
    }

    // 4. Launch every step's execution chain concurrently. Each chain waits
    // for its own `dependsOn` completions, runs the step via `#runStep()`,
    // and settles its own completion signal so dependents can proceed.
    let fatalError: unknown;
    // Every failed step whose write may have taken effect, fatal or not.
    const unknownSteps: string[] = [];

    const chains = config.steps.map(step => {
      const deps = step.dependsOn ?? [];
      // A `dependsOn` entry naming a step that doesn't exist in `config.steps`
      // is a dangling reference. Neither WorkflowValidator nor detectCycles
      // treats that as an error (see dag.ts) — it's out of scope for this
      // scheduler too, so it's treated as already-satisfied rather than
      // leaving the step waiting on a completion signal that would never
      // arrive.
      const readyPromise = Promise.all(
        deps.map(dep => completions.get(dep)?.promise ?? Promise.resolve()),
      );

      return readyPromise.then(
        async () => {
          // Guaranteed to exist: every step's completion signal was created
          // in the loop above, over this same `config.steps` array.
          const completion = completions.get(step.name)!;
          if (fatalError !== undefined) {
            // A fatal failure elsewhere already occurred; do not start new work.
            // This ensures steps waiting on slow dependencies never start their
            // side effects (e.g. HTTP calls) once the workflow is already doomed.
            completion.reject(fatalError);
            throw fatalError;
          }
          try {
            const stepError = await this.#runStep(
              runId,
              config.name,
              step,
              ctx,
              scheduleContextWrite,
            );
            if (stepError !== undefined) {
              if (stepError.outcomeUnknown === true) {
                unknownSteps.push(safeText(step.name));
              }
              stepErrors.push(stepError);
            }
            completion.resolve();
          } catch (err) {
            if (isOutcomeUnknown(err)) {
              unknownSteps.push(safeText(step.name));
            }
            if (fatalError === undefined) {
              fatalError = err;
            }
            completion.reject(err);
            throw err;
          }
        },
        (depErr: unknown) => {
          // A dependency (or one of ITS dependencies) failed fatally, so this
          // step is never attempted. Reject this step's own completion too,
          // propagating the failure through the rest of its dependent subtree
          // instead of leaving them waiting forever.
          completions.get(step.name)!.reject(depErr);
          throw depErr;
        },
      );
    });

    // allSettled (not all) so a fatal failure in one branch doesn't stop us
    // from waiting for every OTHER, unrelated branch to finish running and
    // flush its own context write.
    await Promise.allSettled(chains);
    await writeQueue;

    if (fatalError !== undefined) {
      // The rejection carries only the first fatal error, so name every other uncertain write too.
      if (unknownSteps.length > 0 && fatalError instanceof CogniPipeError) {
        throw new CogniPipeError(fatalError.message, {
          code: fatalError.code,
          context: {
            ...fatalError.context,
            outcomeUnknown: true,
            outcomeUnknownSteps: unknownSteps,
          },
          cause: isError(fatalError.cause) ? fatalError.cause : undefined,
        });
      }
      throw fatalError;
    }

    // 5. Sort errors by declaration order to ensure deterministic output regardless
    // of which independent continueOnError step finishes first.
    const order = new Map(config.steps.map((s, i) => [s.name, i]));
    stepErrors.sort((a, b) => order.get(a.stepName)! - order.get(b.stepName)!);

    // 6. Resolve the declared outputs from the final context.
    const outputs = resolveOutputs(config.outputs, ctx, {
      runId,
      failedSteps: stepErrors.map(({ stepName }) => safeText(stepName)),
      unknownSteps,
    });

    return { context: ctx, stepErrors, runId, outputs };
  }

  /**
   * Executes a single step: instantiate → interpolate → beforeExecute →
   * execute (with retry) → store result → afterExecute.
   *
   * Emits `step:start` right after instantiation, `step:complete` once
   * afterExecute() has succeeded, and `step:error` for any failure inside the
   * try block (see {@link WorkflowExecutor.on} for the delivery contract).
   *
   * @param runId - Identifier of the enclosing `run()` call, carried on every event payload.
   * @param workflowName - The running workflow's `name`, carried on every event payload.
   * @param step - The step to execute.
   * @param ctx - The ExecutionContext as of the moment every entry in this
   *   step's `dependsOn` has completed. Read once at the start and used for
   *   interpolation, `beforeExecute`, and every retry attempt of `execute` —
   *   matching the sequential executor, a step's own view of the context
   *   never shifts mid-execution just because a sibling branch wrote to it.
   * @param scheduleContextWrite - Serialized context-write queue (see `run()`).
   *   Returns the ExecutionContext as of immediately after this step's own
   *   write is applied, so `afterExecute` sees this step's own result.
   * @returns `undefined` on success. A {@link StepError} if the step failed
   *   and `continueOnError` is `true` — the caller is responsible for pushing
   *   it into the shared `stepErrors` accumulator. Throws directly for a
   *   fatal (non-`continueOnError`) failure.
   */
  async #runStep(
    runId: string,
    workflowName: string,
    step: StepConfig,
    ctx: ExecutionContext,
    scheduleContextWrite: (stepName: string, result: StepResult) => Promise<ExecutionContext>,
  ): Promise<StepError | undefined> {
    // Node instantiation is deliberately kept OUTSIDE the try/catch below.
    // The upfront `registry.has()` pass in run() already guarantees `step.uses`
    // is registered, so instantiate() only fails on a broken node constructor
    // (NODE_INSTANTIATION_FAILED) — a setup/wiring bug distinct from a step
    // *execution* failure, so it is not eligible for continueOnError and is
    // not re-wrapped as STEP_EXECUTION_FAILED.
    const node = this.#registry.instantiate(step.uses);

    // step:start fires once per step: after a successful instantiate() (so an
    // instantiation failure emits nothing), before interpolation and
    // beforeExecute(), and never again on retries. `stepStartTime` is the origin
    // for step:error's durationMs; the execute-loop `startTime` below stays the
    // origin for StepResult.durationMs and step:complete's durationMs.
    const stepStartTime = Date.now();
    this.#emit('step:start', {
      runId,
      workflowName,
      stepName: step.name,
      uses: step.uses,
      startedAt: new Date(stepStartTime).toISOString(),
    });

    // Remembered across retries: a later, cleaner failure cannot undo an earlier possible write.
    let sawUnknownOutcome = false;

    try {
      // Config interpolation and beforeExecute() are inside this try block
      // because interpolation failures must propagate as STEP_EXECUTION_FAILED,
      // and a failing precondition check in beforeExecute() should respect
      // `continueOnError` the same way execute() failures do.
      const resolvedConfig = interpolateConfig(step.config, ctx);

      if (node.beforeExecute !== undefined) {
        await node.beforeExecute(resolvedConfig, ctx);
      }

      // Retry loop. `maxAttempts` is 1 when `step.retry` is absent, so an
      // unconfigured step always takes exactly this same single pass —
      // retry is entirely opt-in. `startTime` is captured before the loop
      // so `durationMs` below reflects total wall-clock time across every
      // attempt plus every inter-attempt delay, not just the final attempt.
      const startTime = Date.now();
      const maxAttempts = step.retry?.attempts ?? 1;
      let attemptIndex = 0;
      let output: NodeOutput;
      while (true) {
        try {
          output = await node.execute(resolvedConfig, ctx);
          break;
        } catch (attemptErr) {
          sawUnknownOutcome ||= isOutcomeUnknown(attemptErr);
          if (
            attemptIndex + 1 >= maxAttempts ||
            isNotRetryable(attemptErr) ||
            (step.retry?.onUnknownOutcome === 'stop' && isOutcomeUnknown(attemptErr))
          ) {
            // Retries exhausted (or none configured) — rethrow so the
            // outer catch below handles continueOnError / STEP_EXECUTION_FAILED.
            throw attemptErr;
          }
          // step.retry is guaranteed defined here: this branch only runs
          // when attemptIndex + 1 < maxAttempts, which is only possible
          // when maxAttempts > 1 — and maxAttempts defaults to 1 exactly
          // when step.retry is undefined. So reaching this line implies
          // step.retry was set.
          const delay = computeBackoffDelay(step.retry!, attemptIndex);
          await sleep(delay);
          attemptIndex++;
        }
      }
      const durationMs = Date.now() - startTime;

      const stepResult: StepResult = {
        output,
        completedAt: new Date().toISOString(),
        durationMs,
        retryCount: attemptIndex,
      };

      // Serialized through run()'s write queue so a concurrently-completing
      // sibling step's own read-modify-write of `steps` can never race with
      // this one. Resolves to the context AS OF right after this write, which
      // is what afterExecute() below is given.
      const nextCtx = await scheduleContextWrite(step.name, stepResult);

      if (node.afterExecute !== undefined) {
        await node.afterExecute(output, nextCtx);
      }

      // step:complete fires only after afterExecute() succeeded (the context
      // write is already applied). Every field comes from the StepResult that
      // was just stored, so listeners and downstream interpolation never disagree.
      this.#emit('step:complete', {
        runId,
        workflowName,
        stepName: step.name,
        uses: step.uses,
        output: stepResult.output,
        durationMs: stepResult.durationMs,
        retryCount: stepResult.retryCount,
        completedAt: stepResult.completedAt,
      });

      return undefined;
    } catch (err) {
      const error = toError(err);

      // step:error carries the ORIGINAL error, never the STEP_EXECUTION_FAILED
      // wrapper built below. It is emitted before the continueOnError branch
      // decides whether to rethrow, so a fatal step's event always arrives
      // before run() rejects.
      // Only present when the node said the write may have taken effect — see isOutcomeUnknown().
      const unknownOutcome =
        sawUnknownOutcome || isOutcomeUnknown(error) ? ({ outcomeUnknown: true } as const) : {};

      this.#emit('step:error', {
        runId,
        workflowName,
        stepName: step.name,
        uses: step.uses,
        error,
        continued: step.continueOnError === true,
        durationMs: Date.now() - stepStartTime,
        failedAt: new Date().toISOString(),
        ...unknownOutcome,
      });

      if (step.continueOnError === true) {
        // Do NOT store a StepResult for a failed step — downstream steps that
        // try to interpolate this step's output will throw INTERPOLATION_ERROR,
        // which is intentional and informative.
        return {
          stepName: step.name,
          error,
          ...unknownOutcome,
        };
      }

      const detail = excerpt(describeThrown(err), MAX_ERROR_TEXT_CHARS);
      const sentence = detail.replace(/\.?$/, '.');
      throw new CogniPipeError(
        `Step "${safeText(step.name)}" failed: ${sentence} Check the step's config and the node's documentation.`,
        {
          code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
          // runId and outcomeUnknown let a caller of run() (the CLI, a scheduler's onError) correlate
          // the failure and learn that the write may have taken effect, without a listener.
          context: { runId, stepName: step.name, uses: step.uses, ...unknownOutcome },
          cause: isError(err) ? err : undefined,
        },
      );
    }
  }

  /**
   * Delivers an event payload to every listener registered for `event`.
   *
   * Iterates a snapshot of the listener set, so a listener that unsubscribes
   * another (or itself) cannot skip or repeat a delivery within this emission.
   * Listener failures are contained: a synchronous throw is caught and an async
   * rejection is handled via `.catch`; both surface only as a
   * `process.emitWarning(..., 'CogniPipeListenerWarning')`. The promise returned
   * by an async listener is deliberately not awaited — a slow or broken listener
   * must never delay or fail the workflow.
   *
   * @param event - The event name being emitted.
   * @param payload - That event's typed payload.
   */
  #emit<K extends ExecutionEventName>(event: K, payload: ExecutionEventMap[K]): void {
    const listeners = this.#listeners.get(event);
    if (listeners === undefined || listeners.size === 0) {
      return;
    }

    const reportListenerFailure = (reason: unknown): void => {
      // describeThrown() cannot throw, so this last-resort reporter cannot either.
      process.emitWarning(
        `A "${event}" listener failed and was ignored: ${describeThrown(reason)}`,
        'CogniPipeListenerWarning',
      );
    };

    for (const listener of [...listeners]) {
      try {
        const outcome = listener(payload);
        if (outcome !== undefined) {
          // Fire-and-forget: run() never awaits a listener's promise.
          void Promise.resolve(outcome).catch(reportListenerFailure);
        }
      } catch (err) {
        reportListenerFailure(err);
      }
    }
  }
}
