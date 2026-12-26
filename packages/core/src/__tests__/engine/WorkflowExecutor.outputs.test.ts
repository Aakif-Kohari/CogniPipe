/**
 * @module WorkflowExecutor.outputs.test
 *
 * Covers the workflow `outputs` block: raw values, defaults, failure reporting
 * and isolation between runs.
 */

import type { NodeOutput, StepConfig, WorkflowConfig } from '@cognipipe/types';
import { WorkflowExecutor } from '../../engine/WorkflowExecutor';
import { NodeRegistry, type NodeConstructor } from '../../engine/NodeRegistry';
import { CogniPipeError, isCogniPipeError } from '../../errors/CogniPipeError';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes';

const executed = jest.fn();

/** Returns `{ value: config.value }`, or throws when `config.fail` is set. */
class ValueNode {
  async execute(config: Record<string, unknown>): Promise<NodeOutput> {
    executed(config);
    if (config['getter'] === true) {
      return {
        get value(): unknown {
          throw new Error('getter boom');
        },
      };
    }
    if (config['fail'] === true) {
      throw new CogniPipeError('boom', {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: { outcomeUnknown: config['unknown'] === true },
      });
    }
    return { value: config['value'] };
  }
}

function makeExecutor(): WorkflowExecutor {
  const registry = new NodeRegistry();
  registry.register('value', ValueNode as unknown as NodeConstructor);
  return new WorkflowExecutor(registry);
}

function step(name: string, value: unknown, extra: Partial<StepConfig> = {}): StepConfig {
  return { name, uses: 'value', config: { value }, ...extra };
}

function workflow(steps: StepConfig[], outputs?: WorkflowConfig['outputs']): WorkflowConfig {
  return { name: 'outputs-test', version: '1.0.0', steps, outputs };
}

beforeEach(() => executed.mockClear());

describe('WorkflowExecutor outputs', () => {
  it.each([
    ['string', 'hello'],
    ['number', 42],
    ['boolean', true],
    ['object', { a: { b: 1 } }],
    ['array', [1, 'two']],
  ])('returns a %s output raw', async (_type, value) => {
    const result = await makeExecutor().run(
      workflow([step('a', value)], { result: { from: 'steps.a.output.value' } }),
    );

    expect(result.outputs).toEqual({ result: value });
  });

  it('resolves two outputs from two steps, with array indexes and hyphenated names', async () => {
    const result = await makeExecutor().run(
      workflow([step('fetch-story', { urls: ['u1', 'u2'] }), step('write-blurb', 'text')], {
        'story-url': { from: 'steps.fetch-story.output.value.urls[1]' },
        summary: { from: 'steps.write-blurb.output.value' },
      }),
    );

    expect(result.outputs).toEqual({ 'story-url': 'u2', summary: 'text' });
  });

  it('resolves an output from a trigger seed key', async () => {
    const result = await makeExecutor().run(
      workflow([step('a', 1)], { id: { from: 'trigger.body.id' } }),
      { trigger: { body: { id: 7 } } },
    );

    expect(result.outputs).toEqual({ id: 7 });
  });

  it('uses the default when a continueOnError step failed', async () => {
    const result = await makeExecutor().run(
      workflow([step('a', 1, { config: { fail: true }, continueOnError: true })], {
        url: { from: 'steps.a.output.value', default: 'unknown' },
      }),
    );

    expect(result.outputs).toEqual({ url: 'unknown' });
    expect(result.stepErrors).toHaveLength(1);
  });

  it.each([0, '', false])('keeps the falsy value %p instead of the default', async value => {
    const result = await makeExecutor().run(
      workflow([step('a', value)], {
        result: { from: 'steps.a.output.value', default: 'fallback' },
      }),
    );

    expect(result.outputs).toEqual({ result: value });
  });

  it('applies a default for a null value, including a null default', async () => {
    const result = await makeExecutor().run(
      workflow([step('a', null)], {
        first: { from: 'steps.a.output.value', default: 'fallback' },
        second: { from: 'steps.a.output.value', default: null },
      }),
    );

    expect(result.outputs).toEqual({ first: 'fallback', second: null });
  });

  it('returns {} when the workflow declares no outputs', async () => {
    const result = await makeExecutor().run(workflow([step('a', 1)]));

    expect(result.outputs).toEqual({});
  });

  it('gives each run() independent outputs, including defaults', async () => {
    const executor = makeExecutor();
    const config = workflow([step('a', 1)], {
      value: { from: 'trigger.value', default: { tags: [] as string[] } },
    });

    const first = await executor.run(config);
    (first.outputs['value'] as { tags: string[] }).tags.push('changed');
    const second = await executor.run(config);
    const third = await executor.run(config, { trigger: { value: 'seeded' } });

    expect(second.outputs).toEqual({ value: { tags: [] } });
    expect(third.outputs).toEqual({ value: 'seeded' });
  });

  it('fails with WORKFLOW_OUTPUT_FAILED after every step ran', async () => {
    expect.assertions(6);
    try {
      await makeExecutor().run(
        workflow([step('a', 1), step('b', 2, { dependsOn: ['a'] })], {
          summary: { from: 'steps.a.output.missing' },
        }),
      );
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      const error = err as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_OUTPUT_FAILED);
      expect(error.message).toContain('"summary"');
      expect(error.message).toContain('continueOnError');
      expect(error.context).toEqual({
        outputName: 'summary',
        from: 'steps.a.output.missing',
        runId: expect.any(String),
      });
      expect(executed).toHaveBeenCalledTimes(2);
    }
  });

  it('keeps the unknown-outcome warning when an output fails', async () => {
    expect.assertions(3);
    try {
      await makeExecutor().run(
        workflow([step('a', 1, { config: { fail: true, unknown: true }, continueOnError: true })], {
          summary: { from: 'steps.a.output.value' },
        }),
      );
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      const error = err as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_OUTPUT_FAILED);
      expect(error.context).toMatchObject({
        failedSteps: ['a'],
        outcomeUnknown: true,
        outcomeUnknownSteps: ['a'],
      });
    }
  });

  it('rejects with STEP_EXECUTION_FAILED on a fatal failure, without resolving outputs', async () => {
    expect.assertions(2);
    try {
      await makeExecutor().run(
        workflow([step('a', 1, { config: { fail: true } })], {
          summary: { from: 'steps.a.output.value' },
        }),
      );
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
    }
  });
});

describe('WorkflowExecutor output defaults', () => {
  it('rejects a default that cannot be copied before any step runs', async () => {
    expect.assertions(3);
    try {
      await makeExecutor().run(
        workflow([step('a', 1)], { bad: { from: 'trigger.x', default: () => 1 } }),
      );
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
      expect(executed).not.toHaveBeenCalled();
    }
  });
});

describe('WorkflowExecutor output that throws while being read', () => {
  it('fails with WORKFLOW_OUTPUT_FAILED, keeping the warning, even with a default', async () => {
    expect.assertions(3);
    try {
      await makeExecutor().run(
        workflow(
          [
            step('a', 1, { config: { getter: true } }),
            step('b', 1, { config: { fail: true, unknown: true }, continueOnError: true }),
          ],
          { x: { from: 'steps.a.output.value', default: 'unused' } },
        ),
      );
    } catch (err) {
      const error = err as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_OUTPUT_FAILED);
      expect(error.context).toMatchObject({ outputName: 'x', outcomeUnknownSteps: ['b'] });
      expect((error.cause as Error).message).toBe('getter boom');
    }
  });
});
