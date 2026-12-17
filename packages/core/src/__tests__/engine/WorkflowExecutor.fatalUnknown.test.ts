import type { IBaseNode, IExecutionContext, NodeConfig, NodeOutput } from '@cognipipe/types';
import { WorkflowExecutor } from '../../engine/WorkflowExecutor.js';
import { NodeRegistry } from '../../engine/NodeRegistry.js';
import { CogniPipeError } from '../../errors/CogniPipeError.js';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes.js';
import { isPreSendFailure } from '../../errors/outcomeUnknown.js';

let calls = 0;
class Fail implements IBaseNode {
  async execute(config: NodeConfig, _ctx: IExecutionContext): Promise<NodeOutput> {
    calls += 1;
    throw new CogniPipeError('failed', {
      code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
      context: (config as { context: Record<string, unknown> }).context,
    });
  }
}

function executor(): WorkflowExecutor {
  const registry = new NodeRegistry();
  registry.register('@cognipipe/node-fail', Fail);
  return new WorkflowExecutor(registry);
}

const step = (name: string, context: Record<string, unknown>, extra = {}) => ({
  name,
  uses: '@cognipipe/node-fail',
  config: { context },
  ...extra,
});

describe('unknown outcomes on a fatal rejection', () => {
  it.each([true, false])(
    'names another uncertain step (continueOnError: %s)',
    async continueOnError => {
      await expect(
        executor().run({
          name: 'w',
          version: '1.0.0',
          steps: [step('a', {}), step('b', { outcomeUnknown: true }, { continueOnError })],
        }),
      ).rejects.toMatchObject({
        context: { stepName: 'a', outcomeUnknown: true, outcomeUnknownSteps: ['b'] },
      });
    },
  );

  it('does not retry a failure marked retryable: false', async () => {
    calls = 0;
    await expect(
      executor().run({
        name: 'w',
        version: '1.0.0',
        steps: [step('a', { retryable: false }, { retry: { attempts: 3, delayMs: 0 } })],
      }),
    ).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe('isPreSendFailure', () => {
  it.each([{ code: 'ECONNREFUSED' }, { code: 'ENOTFOUND' }, { message: 'bad port' }])(
    'is true for %p',
    cause => {
      expect(isPreSendFailure(new TypeError('fetch failed', { cause }))).toBe(true);
    },
  );

  it.each([undefined, null, new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }])(
    'is false for %p',
    value => {
      expect(isPreSendFailure(value)).toBe(false);
    },
  );
});
