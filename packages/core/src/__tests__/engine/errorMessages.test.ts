/**
 * @module errorMessages.test
 *
 * Pins the actionable-message rubric (what failed / which thing, bounded / how to fix /
 * complete sentence ending in a period) for the core call sites changed by issue #227.
 */

import type { IBaseNode, IExecutionContext, NodeConfig, NodeOutput } from '@cognipipe/types';
import { ExecutionContext } from '../../engine/ExecutionContext';
import { NodeRegistry } from '../../engine/NodeRegistry';
import { WorkflowExecutor } from '../../engine/WorkflowExecutor';
import { WorkflowParser } from '../../engine/WorkflowParser';
import { WorkflowValidator } from '../../engine/WorkflowValidator';
import { parseCron } from '../../engine/cron';
import { resolveTemplate } from '../../engine/interpolation';
import { CogniPipeError, isCogniPipeError } from '../../errors/CogniPipeError';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes';

function thrown(fn: () => unknown): CogniPipeError {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(isCogniPipeError(caught)).toBe(true);
  return caught as CogniPipeError;
}

const validator = new WorkflowValidator();
const step = { name: 'a', uses: '@cognipipe/node-http' };
const valid = { name: 'wf', version: '1.0.0', steps: [step] };
const validate = (raw: unknown): CogniPipeError => thrown(() => validator.validate(raw));

describe('schema type messages', () => {
  const cases: [string, unknown, string, string][] = [
    [
      'missing uses',
      { ...valid, steps: [{ name: 'a' }] },
      'steps[0].uses',
      'Step "uses" must be a package name string, e.g. "@cognipipe/node-http"',
    ],
    [
      'missing version',
      { name: 'wf', steps: [step] },
      'version',
      'Workflow "version" must be a string, e.g. "1.0.0"',
    ],
    [
      'missing name',
      { version: '1.0.0', steps: [step] },
      'name',
      'Workflow "name" must be a string, e.g. "my-workflow"',
    ],
    [
      'numeric name',
      { ...valid, name: 123 },
      'name',
      'Workflow "name" must be a string, e.g. "my-workflow"',
    ],
    [
      'bad description',
      { ...valid, description: 5 },
      'description',
      'Workflow "description" must be a string',
    ],
    [
      'steps not array',
      { ...valid, steps: 'nope' },
      'steps',
      'Workflow "steps" must be an array of step objects',
    ],
    [
      'step not object',
      { ...valid, steps: ['x'] },
      'steps[0]',
      'Each step must be an object with a "name" and a "uses" field',
    ],
    [
      'config not object',
      { ...valid, steps: [{ ...step, config: 'x' }] },
      'steps[0].config',
      'Step "config" must be an object of key-value pairs',
    ],
    [
      'continueOnError string',
      { ...valid, steps: [{ ...step, continueOnError: 'yes' }] },
      'steps[0].continueOnError',
      'Step "continueOnError" must be a boolean (true or false)',
    ],
    [
      'retry string',
      { ...valid, steps: [{ ...step, retry: 'always' }] },
      'steps[0].retry',
      'Step "retry" must be an object with "attempts" and "delayMs"',
    ],
    [
      'root string',
      'just a string',
      '',
      'A workflow must be an object with "name", "version" and "steps"',
    ],
    [
      'uses number',
      { ...valid, steps: [{ name: 'a', uses: 5 }] },
      'steps[0].uses',
      'Step "uses" must be a package name string, e.g. "@cognipipe/node-http"',
    ],
  ];

  it.each(cases)('%s', (_label, raw, path, message) => {
    const err = validate(raw);
    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
    expect(
      err.message.startsWith(
        `Workflow validation failed at "${path === '' ? '(root)' : path}": ${message}.`,
      ),
    ).toBe(true);
    expect(err.context?.['path']).toBe(path);
    expect(Object.keys(err.context ?? {}).sort()).toEqual(['path', 'received']);
    expect(Object.keys(err.toJSON()).sort()).toEqual(['code', 'context', 'message', 'name']);
  });
});

describe('echoed values are bounded', () => {
  const long = 'a'.repeat(10_000);

  it('truncates a duplicate step name', () => {
    const err = validate({
      ...valid,
      steps: [
        { ...step, name: long },
        { ...step, name: long },
      ],
    });
    expect(err.message).toContain('Duplicate step name "');
    expect(err.message).toContain('rename one of the duplicates.');
    expect(err.message.length).toBeLessThan(600);
  });

  it('truncates an unknown dependsOn target', () => {
    const err = validate({ ...valid, steps: [{ ...step, dependsOn: [long] }] });
    expect(err.message).toContain('Add a step with that name or fix the dependsOn entry.');
    expect(err.message.length).toBeLessThan(600);
  });
});

describe('parser messages', () => {
  const parser = new WorkflowParser();

  it('keeps the YAML message to one line, ends with a hint and keeps the cause', () => {
    const err = thrown(() => parser.parseYAML('a: 1\n  b: [', 'bad.yaml'));
    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_PARSE_ERROR);
    expect(err.message).not.toContain('\n');
    expect(err.message.endsWith('Check the YAML syntax at that line and column.')).toBe(true);
    expect(err.cause).toBeInstanceOf(Error);
  });

  it('ends the JSON message with a hint', () => {
    const err = thrown(() => parser.parseJSON('{bad', 'bad.json'));
    expect(err.message.endsWith('Check the JSON syntax near that position.')).toBe(true);
  });
});

describe('interpolation messages', () => {
  it('explains an empty expression', () => {
    const err = thrown(() => resolveTemplate('{{ }}', new ExecutionContext()));
    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.INTERPOLATION_ERROR);
    expect(err.message).toContain('Reference a context path such as');
    expect(err.message.endsWith('.')).toBe(true);
  });

  it('bounds a long expression in the message but not in the context', () => {
    const long = 'x'.repeat(5000);
    const err = thrown(() => resolveTemplate(`{{ ${long} }}`, new ExecutionContext()));
    expect(err.message.length).toBeLessThan(500);
    expect(err.context?.['expression']).toBe(long);
  });
});

describe('registry, cron and executor messages', () => {
  it('bounds a long unregistered type', () => {
    const err = thrown(() => new NodeRegistry().get('t'.repeat(5000)));
    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_NOT_REGISTERED);
    expect(err.message.length).toBeLessThan(600);
  });

  it('adds a hint and bounds a constructor failure while keeping the cause', () => {
    const registry = new NodeRegistry();
    registry.register(
      'boom',
      class implements IBaseNode {
        constructor() {
          throw new Error('c'.repeat(5000));
        }
        async execute(): Promise<NodeOutput> {
          return {};
        }
      },
    );
    const err = thrown(() => registry.instantiate('boom'));
    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_INSTANTIATION_FAILED);
    expect(err.message.endsWith("Check the node's constructor and its dependencies.")).toBe(true);
    expect(err.message.length).toBeLessThan(800);
    expect((err.cause as Error).message).toHaveLength(5000);
  });

  it('does not double the period of a constructor message that already ends with one', () => {
    const registry = new NodeRegistry();
    registry.register(
      'dot',
      class implements IBaseNode {
        constructor() {
          throw new Error('Missing dependency.');
        }
        async execute(): Promise<NodeOutput> {
          return {};
        }
      },
    );
    expect(thrown(() => registry.instantiate('dot')).message).toContain(
      'Missing dependency. Check',
    );
  });

  it('ends every cron message with a period', () => {
    for (const expr of [
      '60 * * * *',
      '* * *',
      '1-x * * * *',
      '5-1 * * * *',
      '*/0 * * * *',
      '1/5 * * * *',
    ]) {
      const err = thrown(() => parseCron(expr));
      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.SCHEDULE_INVALID);
      expect(err.message.endsWith('.')).toBe(true);
    }
  });

  it('bounds and finishes a step failure message and keeps the cause', async () => {
    class Fail implements IBaseNode {
      async execute(_c: NodeConfig, _x: IExecutionContext): Promise<NodeOutput> {
        throw new Error('e'.repeat(5000));
      }
    }
    const registry = new NodeRegistry();
    registry.register('fail', Fail);
    const wf = { name: 'wf', version: '1.0.0', steps: [{ name: 'a', uses: 'fail', config: {} }] };
    const err = await new WorkflowExecutor(registry).run(wf).then(
      () => undefined,
      (e: unknown) => e as CogniPipeError,
    );
    expect(isCogniPipeError(err)).toBe(true);
    expect(err?.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
    expect(err?.message.endsWith("Check the step's config and the node's documentation.")).toBe(
      true,
    );
    expect(err?.message.length).toBeLessThan(800);
    expect((err?.cause as Error).message).toHaveLength(5000);
  });
});
