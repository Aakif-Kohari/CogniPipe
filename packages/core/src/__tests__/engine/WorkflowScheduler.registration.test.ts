import type { IBaseNode, IExecutionContext, NodeConfig, NodeOutput } from '@cognipipe/types';
import { WorkflowScheduler } from '../../engine/WorkflowScheduler';
import { WorkflowExecutor } from '../../engine/WorkflowExecutor';
import { NodeRegistry } from '../../engine/NodeRegistry';
import { CogniPipeError, isCogniPipeError } from '../../errors/CogniPipeError';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes';

class EchoNode implements IBaseNode {
  async execute(config: NodeConfig, _ctx: IExecutionContext): Promise<NodeOutput> {
    return { echoed: config };
  }
}

describe('WorkflowScheduler.schedule() — upfront workflow validation', () => {
  let scheduler: WorkflowScheduler;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
    const registry = new NodeRegistry();
    registry.register('@cognipipe/node-echo', EchoNode);
    scheduler = new WorkflowScheduler(new WorkflowExecutor(registry));
  });

  afterEach(() => {
    scheduler.stopAll();
    jest.useRealTimers();
  });

  it('throws NODE_NOT_REGISTERED at schedule() time, not at first fire, and arms nothing', () => {
    expect.assertions(5);

    try {
      scheduler.schedule(
        {
          name: 'typo',
          version: '1.0.0',
          steps: [{ name: 'a', uses: '@cognipipe/node-ecko', config: {} }],
        },
        '* * * * *',
      );
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_NOT_REGISTERED);
      expect((err as CogniPipeError).message).toContain('@cognipipe/node-ecko');
    }

    expect(scheduler.listJobs()).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('throws CIRCULAR_DEPENDENCY at schedule() time', () => {
    expect.assertions(2);

    try {
      scheduler.schedule(
        {
          name: 'cycle',
          version: '1.0.0',
          steps: [
            { name: 'a', uses: '@cognipipe/node-echo', config: {}, dependsOn: ['b'] },
            { name: 'b', uses: '@cognipipe/node-echo', config: {}, dependsOn: ['a'] },
          ],
        },
        '* * * * *',
      );
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.CIRCULAR_DEPENDENCY);
    }
  });

  it('does not consume an auto id when the workflow is rejected', () => {
    expect(() =>
      scheduler.schedule(
        {
          name: 'typo',
          version: '1.0.0',
          steps: [{ name: 'a', uses: '@cognipipe/node-missing', config: {} }],
        },
        '* * * * *',
      ),
    ).toThrow();

    const job = scheduler.schedule(
      {
        name: 'ok',
        version: '1.0.0',
        steps: [{ name: 'a', uses: '@cognipipe/node-echo', config: {} }],
      },
      '* * * * *',
    );

    expect(job.id).toBe('job-1');
  });
});

describe('WorkflowExecutor.assertRunnable() — bounded diagnostics', () => {
  it('bounds an oversized `uses` in the message and the context', () => {
    const registry = new NodeRegistry();
    const executor = new WorkflowExecutor(registry);
    const huge = `@cognipipe/${'x'.repeat(5_000)}`;

    let thrown: unknown;
    try {
      executor.assertRunnable({
        name: 'wf',
        version: '1.0.0',
        steps: [{ name: 'a', uses: huge, config: {} }],
      });
    } catch (err) {
      thrown = err;
    }

    expect(isCogniPipeError(thrown)).toBe(true);
    const err = thrown as CogniPipeError;
    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_NOT_REGISTERED);
    expect(err.message.length).toBeLessThan(500);
    expect(String(err.context?.['uses']).length).toBeLessThan(150);
  });
});

describe('WorkflowExecutor.assertRunnable() — credentials and long names in diagnostics', () => {
  it('masks URL credentials in `uses` in both the message and the context', () => {
    const executor = new WorkflowExecutor(new NodeRegistry());

    let thrown: unknown;
    try {
      executor.assertRunnable({
        name: 'wf',
        version: '1.0.0',
        steps: [{ name: 'a', uses: 'https://alice:hunter2@example.invalid/x', config: {} }],
      });
    } catch (err) {
      thrown = err;
    }

    const err = thrown as CogniPipeError;
    expect(JSON.stringify([err.message, err.context])).not.toContain('hunter2');
  });

  it('bounds a long step name in a cycle diagnostic to 80 characters', () => {
    const registry = new NodeRegistry();
    registry.register('@cognipipe/node-echo', EchoNode);
    const name = 'a'.repeat(150);

    let thrown: unknown;
    try {
      new WorkflowExecutor(registry).assertRunnable({
        name: 'wf',
        version: '1.0.0',
        steps: [{ name, uses: '@cognipipe/node-echo', config: {}, dependsOn: [name] }],
      });
    } catch (err) {
      thrown = err;
    }

    const err = thrown as CogniPipeError;
    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.CIRCULAR_DEPENDENCY);
    expect(err.message).not.toContain('a'.repeat(100));
    expect(JSON.stringify(err.context)).not.toContain('a'.repeat(100));
  });
});
