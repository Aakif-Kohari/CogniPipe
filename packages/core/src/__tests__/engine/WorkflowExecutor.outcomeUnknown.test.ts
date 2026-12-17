/**
 * @module WorkflowExecutor.outcomeUnknown.test
 *
 * Tests for the `outcomeUnknown` flag on StepError and on the step:error event. Lives in its
 * own file so the existing executor test files stay untouched as the backward-compatibility
 * baseline. Uses inline test doubles only — it must not import from @cognipipe/sdk.
 */

import type {
  ExecutionEventMap,
  ExecutionEventName,
  IBaseNode,
  IExecutionContext,
  NodeConfig,
  NodeOutput,
  WorkflowConfig,
} from '@cognipipe/types';
import { WorkflowExecutor } from '../../engine/WorkflowExecutor.js';
import { NodeRegistry } from '../../engine/NodeRegistry.js';
import { CogniPipeError, isCogniPipeError } from '../../errors/CogniPipeError.js';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes.js';

// ---- Inline test doubles — do not import from @cognipipe/sdk ----

class EchoNode implements IBaseNode {
  async execute(config: NodeConfig, _ctx: IExecutionContext): Promise<NodeOutput> {
    return { echoed: config };
  }
}

/** Fails with whatever `config.thrown` says, so one class covers every error shape. */
class ThrowingNode implements IBaseNode {
  async execute(config: NodeConfig, _ctx: IExecutionContext): Promise<NodeOutput> {
    throw (config as { thrown: unknown }).thrown;
  }
}

// ---- Helpers ----

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Builds a minimal valid WorkflowConfig with the given steps. */
function buildWorkflow(steps: WorkflowConfig['steps']): WorkflowConfig {
  return { name: 'test-workflow', version: '1.0.0', steps };
}

/** Returns the item at `index`, throwing when absent so tests need no `!` assertions. */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`Expected an item at index ${index}, but only ${items.length} exist`);
  }
  return item;
}

/** Subscribes to all three events and returns every payload with its event name, in order. */
function recordAll(
  executor: WorkflowExecutor,
): Array<{ type: ExecutionEventName; payload: ExecutionEventMap[ExecutionEventName] }> {
  const events: Array<{
    type: ExecutionEventName;
    payload: ExecutionEventMap[ExecutionEventName];
  }> = [];
  executor.on('step:start', payload => void events.push({ type: 'step:start', payload }));
  executor.on('step:complete', payload => void events.push({ type: 'step:complete', payload }));
  executor.on('step:error', payload => void events.push({ type: 'step:error', payload }));
  return events;
}

function createExecutor(): WorkflowExecutor {
  const registry = new NodeRegistry();
  registry.register('@cognipipe/node-echo', EchoNode);
  registry.register('@cognipipe/node-throw', ThrowingNode);
  return new WorkflowExecutor(registry);
}

/** A write whose request may have reached the server before the connection dropped. */
function unknownOutcomeError(): CogniPipeError {
  return new CogniPipeError('connection reset after the request was sent', {
    code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
    context: { outcomeUnknown: true },
  });
}

describe('WorkflowExecutor outcomeUnknown', () => {
  it('flags StepError and the step:error event when a continueOnError node reports an unknown outcome', async () => {
    const executor = createExecutor();
    const events = recordAll(executor);
    const thrown = unknownOutcomeError();

    const result = await executor.run(
      buildWorkflow([
        {
          name: 'post',
          uses: '@cognipipe/node-throw',
          config: { thrown },
          continueOnError: true,
        },
      ]),
    );

    expect(at(result.stepErrors, 0)).toEqual({
      stepName: 'post',
      error: thrown,
      outcomeUnknown: true,
    });
    const errorEvent = events.find(event => event.type === 'step:error');
    expect(errorEvent?.payload).toMatchObject({ outcomeUnknown: true, continued: true });
  });

  it('flags the step:error event before run() rejects for a fatal step, keeping the original error as cause', async () => {
    expect.assertions(6);
    const executor = createExecutor();
    const events = recordAll(executor);
    const thrown = unknownOutcomeError();

    try {
      await executor.run(
        buildWorkflow([{ name: 'post', uses: '@cognipipe/node-throw', config: { thrown } }]),
      );
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      if (isCogniPipeError(err)) {
        expect(err.cause).toBe(thrown);
        // The rejection itself carries the flag and the run id, so callers need no listener.
        expect(err.context).toMatchObject({ outcomeUnknown: true, stepName: 'post' });
        expect(String(err.context?.['runId'])).toMatch(UUID_V4);
      }
    }

    const errorEvent = events.find(event => event.type === 'step:error');
    expect(errorEvent?.payload).toMatchObject({ outcomeUnknown: true, continued: false });
    expect(errorEvent?.payload.runId).toMatch(UUID_V4);
  });

  it.each([
    ['a plain Error', new Error('plain failure')],
    ['a thrown string', 'plain string'],
    [
      'a CogniPipeError without the flag',
      new CogniPipeError('clean failure', { code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED }),
    ],
    [
      'a truthy-but-not-true flag',
      new CogniPipeError('sloppy flag', {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: { outcomeUnknown: 'yes' },
      }),
    ],
    [
      'an explicit false flag',
      new CogniPipeError('definitely failed', {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: { outcomeUnknown: false },
      }),
    ],
  ])('omits the outcomeUnknown key entirely for %s', async (_label, thrown) => {
    const executor = createExecutor();
    const events = recordAll(executor);

    const result = await executor.run(
      buildWorkflow([
        { name: 'x', uses: '@cognipipe/node-throw', config: { thrown }, continueOnError: true },
      ]),
    );

    expect(Object.hasOwn(at(result.stepErrors, 0), 'outcomeUnknown')).toBe(false);
    const errorEvent = events.find(event => event.type === 'step:error');
    expect(errorEvent).toBeDefined();
    expect(Object.hasOwn(errorEvent?.payload ?? {}, 'outcomeUnknown')).toBe(false);
  });
});

describe('WorkflowExecutor outcomeUnknown across retries', () => {
  it('keeps the flag when an earlier attempt set it and the last one did not', async () => {
    let attempts = 0;
    class FlakyWrite implements IBaseNode {
      async execute(_config: NodeConfig, _ctx: IExecutionContext): Promise<NodeOutput> {
        attempts += 1;
        throw attempts === 1 ? unknownOutcomeError() : new Error('rejected');
      }
    }
    const registry = new NodeRegistry();
    registry.register('@cognipipe/node-flaky', FlakyWrite);

    const result = await new WorkflowExecutor(registry).run(
      buildWorkflow([
        {
          name: 'write',
          uses: '@cognipipe/node-flaky',
          config: {},
          continueOnError: true,
          retry: { attempts: 2, delayMs: 0 },
        },
      ]),
    );

    expect(at(result.stepErrors, 0).outcomeUnknown).toBe(true);
  });
});

describe('WorkflowExecutor unknown outcome with a non-Error first failure', () => {
  it('still adds the steps when the first fatal error has no Error cause', async () => {
    const registry = new NodeRegistry();
    registry.register('@cognipipe/node-throw', ThrowingNode);

    const err: unknown = await new WorkflowExecutor(registry)
      .run(
        buildWorkflow([
          {
            name: 'write',
            uses: '@cognipipe/node-throw',
            config: { thrown: unknownOutcomeError() },
            continueOnError: true,
          },
          {
            name: 'boom',
            uses: '@cognipipe/node-throw',
            config: { thrown: 'plain string' },
            dependsOn: ['write'],
          },
        ]),
      )
      .catch((e: unknown) => e);

    expect(isCogniPipeError(err) && err.cause).toBeUndefined();
    expect(isCogniPipeError(err) && err.context?.['outcomeUnknownSteps']).toEqual(['write']);
  });
});

describe('WorkflowExecutor retry.onUnknownOutcome', () => {
  function writeNode(counter: { calls: number }): new () => IBaseNode {
    return class implements IBaseNode {
      async execute(_config: NodeConfig, _ctx: IExecutionContext): Promise<NodeOutput> {
        counter.calls += 1;
        throw unknownOutcomeError();
      }
    };
  }

  it.each([
    ['stop', 1],
    ['retry', 3],
    [undefined, 3],
  ] as const)('onUnknownOutcome=%s makes %i attempt(s)', async (mode, expected) => {
    const counter = { calls: 0 };
    const registry = new NodeRegistry();
    registry.register('@cognipipe/node-write', writeNode(counter));

    await new WorkflowExecutor(registry).run(
      buildWorkflow([
        {
          name: 'write',
          uses: '@cognipipe/node-write',
          config: {},
          continueOnError: true,
          retry: {
            attempts: 3,
            delayMs: 0,
            ...(mode !== undefined ? { onUnknownOutcome: mode } : {}),
          },
        },
      ]),
    );

    expect(counter.calls).toBe(expected);
  });

  it('still retries an ordinary failure when set to stop', async () => {
    let calls = 0;
    class Flaky implements IBaseNode {
      async execute(_config: NodeConfig, _ctx: IExecutionContext): Promise<NodeOutput> {
        calls += 1;
        throw new Error('definite failure');
      }
    }
    const registry = new NodeRegistry();
    registry.register('@cognipipe/node-flaky', Flaky);

    await new WorkflowExecutor(registry).run(
      buildWorkflow([
        {
          name: 'w',
          uses: '@cognipipe/node-flaky',
          config: {},
          continueOnError: true,
          retry: { attempts: 3, delayMs: 0, onUnknownOutcome: 'stop' },
        },
      ]),
    );

    expect(calls).toBe(3);
  });
});
