/**
 * @module WorkflowExecutor.retry-delay.test
 *
 * A retry delay too long for a Node.js timer must be capped, not run after 1 ms.
 */
import type { NodeOutput, RetryConfig } from '@cognipipe/types';
import { WorkflowExecutor } from '../../engine/WorkflowExecutor';
import { NodeRegistry, type NodeConstructor } from '../../engine/NodeRegistry';

class FailsOnce {
  #calls = 0;

  async execute(): Promise<NodeOutput> {
    this.#calls += 1;
    if (this.#calls === 1) {
      throw new Error('try again');
    }
    return {};
  }
}

describe('WorkflowExecutor retry delay', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each<[string, RetryConfig, number]>([
    ['a delay over the limit', { attempts: 2, delayMs: 3_000_000_000 }, 2_147_483_647],
    ['a short delay', { attempts: 2, delayMs: 5 }, 5],
  ])('waits correctly for %s', async (_label, retry, expected) => {
    const delays: number[] = [];
    jest.spyOn(globalThis, 'setTimeout').mockImplementation(((done: () => void, ms: number) => {
      delays.push(ms);
      done();
      return 0;
    }) as unknown as typeof setTimeout);
    const registry = new NodeRegistry();
    registry.register('once', FailsOnce as unknown as NodeConstructor);

    await new WorkflowExecutor(registry).run({
      name: 'delay',
      version: '1.0.0',
      steps: [{ name: 'a', uses: 'once', retry }],
    });

    expect(delays).toEqual([expected]);
  });
});
