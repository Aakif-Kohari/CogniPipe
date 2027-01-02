/**
 * @module WorkflowExecutor.inputs.test
 *
 * Covers the workflow `inputs` block in run(): seeding, validation before any step, ordering,
 * the unchanged no-inputs path and values that look like templates.
 */

import type { NodeOutput, StepConfig, WorkflowConfig } from '@cognipipe/types';
import { WorkflowExecutor } from '../../engine/WorkflowExecutor';
import { NodeRegistry, type NodeConstructor } from '../../engine/NodeRegistry';
import { CogniPipeError, isCogniPipeError } from '../../errors/CogniPipeError';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes';

const execute = jest.fn();

class EchoNode {
  async execute(config: Record<string, unknown>): Promise<NodeOutput> {
    execute(config);
    return { value: config['value'] };
  }
}

function makeExecutor(): WorkflowExecutor {
  const registry = new NodeRegistry();
  registry.register('echo', EchoNode as unknown as NodeConstructor);
  return new WorkflowExecutor(registry);
}

function workflow(value: string, inputs?: WorkflowConfig['inputs']): WorkflowConfig {
  const step: StepConfig = { name: 'a', uses: 'echo', config: { value } };
  return { name: 'inputs-test', version: '1.0.0', steps: [step], inputs };
}

beforeEach(() => execute.mockClear());

describe('WorkflowExecutor inputs', () => {
  it('lets a step read a provided input', async () => {
    const result = await makeExecutor().run(
      workflow('{{ inputs.repo }}', { repo: { type: 'string' } }),
      { inputs: { repo: 'acme/api' } },
    );

    expect(execute).toHaveBeenCalledWith({ value: 'acme/api' });
    expect(result.context.get('inputs')).toEqual({ repo: 'acme/api' });
  });

  it('applies defaults when no initial data is given, keeping their types', async () => {
    const result = await makeExecutor().run(
      workflow('{{ inputs.n }}', { n: { type: 'number', default: 42 } }),
    );

    expect(result.context.get('inputs')).toEqual({ n: 42 });
    expect(execute).toHaveBeenCalledWith({ value: '42' });
  });

  it('keeps other seeded keys', async () => {
    const result = await makeExecutor().run(
      workflow('{{ trigger.id }}', { repo: { type: 'string', default: 'a/b' } }),
      { trigger: { id: 7 } },
    );

    expect(result.context.get('trigger')).toEqual({ id: 7 });
  });

  it('passes initial.inputs through untouched when the workflow declares none', async () => {
    const seeded = { repo: 'literal' };

    const result = await makeExecutor().run(workflow('{{ inputs.repo }}'), { inputs: seeded });

    expect(result.context.get('inputs')).toBe(seeded);
    expect(execute).toHaveBeenCalledWith({ value: 'literal' });
  });

  it('does not interpolate a value that looks like a template', async () => {
    const literal = '{{ steps.x.output.y }}';

    await makeExecutor().run(workflow('{{ inputs.text }}', { text: { type: 'string' } }), {
      inputs: { text: literal },
    });

    expect(execute).toHaveBeenCalledWith({ value: literal });
  });

  it('lets a step read an input named constructor', async () => {
    await makeExecutor().run(
      workflow('{{ inputs.constructor }}', { constructor: { type: 'string' } }),
      { inputs: { constructor: 'safe' } },
    );

    expect(execute).toHaveBeenCalledWith({ value: 'safe' });
  });

  it('never calls execute() when inputs are invalid', async () => {
    expect.assertions(5);
    try {
      await makeExecutor().run(workflow('x', { n: { type: 'number' } }), {
        inputs: { n: '42' },
      });
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      const error = err as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_INPUT_INVALID);
      expect(error.message).toContain('Input "n" must be a number');
      expect(error.context).toEqual({
        problems: [{ name: 'n', reason: expect.any(String) }],
      });
      expect(execute).not.toHaveBeenCalled();
    }
  });

  it('checks inputs before node registration', async () => {
    expect.assertions(2);
    try {
      await new WorkflowExecutor(new NodeRegistry()).run(
        workflow('x', { repo: { type: 'string' } }),
      );
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_INPUT_INVALID);
    }
  });
});
