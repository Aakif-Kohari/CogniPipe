import type {
  IBaseNode,
  IExecutionContext,
  NodeConfig,
  NodeOutput,
  WorkflowConfig,
} from '@cognipipe/types';
import { WorkflowExecutor } from '../../engine/WorkflowExecutor';
import { NodeRegistry } from '../../engine/NodeRegistry';

class EchoNode implements IBaseNode {
  async execute(config: NodeConfig, _ctx: IExecutionContext): Promise<NodeOutput> {
    await new Promise(resolve => setTimeout(resolve, 5));
    return { echoed: config };
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function workflow(stepName: string): WorkflowConfig {
  return {
    name: `wf-${stepName}`,
    version: '1.0.0',
    steps: [{ name: stepName, uses: '@cognipipe/node-echo', config: {} }],
  };
}

function makeExecutor(): WorkflowExecutor {
  const registry = new NodeRegistry();
  registry.register('@cognipipe/node-echo', EchoNode);
  return new WorkflowExecutor(registry);
}

describe('WorkflowExecutor runId', () => {
  it('stamps every event of one run with the same UUID, equal to result.runId', async () => {
    const executor = makeExecutor();
    const ids: string[] = [];
    executor.on('step:start', e => void ids.push(e.runId));
    executor.on('step:complete', e => void ids.push(e.runId));

    const result = await executor.run(workflow('a'));

    expect(result.runId).toMatch(UUID);
    expect(ids).toEqual([result.runId, result.runId]);
  });

  it('gives two concurrent runs on one executor different runIds', async () => {
    const executor = makeExecutor();
    const byRun = new Map<string, string[]>();
    const record = (e: { runId: string; stepName: string }): void => {
      byRun.set(e.runId, [...(byRun.get(e.runId) ?? []), e.stepName]);
    };
    executor.on('step:start', record);
    executor.on('step:complete', record);

    const [one, two] = await Promise.all([
      executor.run(workflow('first')),
      executor.run(workflow('second')),
    ]);

    expect(one.runId).not.toBe(two.runId);
    expect(byRun.get(one.runId)).toEqual(['first', 'first']);
    expect(byRun.get(two.runId)).toEqual(['second', 'second']);
  });

  it('puts the runId on step:error events too', async () => {
    const registry = new NodeRegistry();
    registry.register(
      '@cognipipe/node-fail',
      class implements IBaseNode {
        async execute(): Promise<NodeOutput> {
          throw new Error('boom');
        }
      },
    );
    const executor = new WorkflowExecutor(registry);
    let seen: string | undefined;
    executor.on('step:error', e => {
      seen = e.runId;
    });

    const result = await executor.run({
      name: 'wf',
      version: '1.0.0',
      steps: [{ name: 'x', uses: '@cognipipe/node-fail', config: {}, continueOnError: true }],
    });

    expect(seen).toBe(result.runId);
  });
});
