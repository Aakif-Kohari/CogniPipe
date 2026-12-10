/**
 * @module workflowJsonSchema.test
 *
 * Tests the published workflow JSON Schema and guards the committed artifact
 * against drift from the source Zod schema.
 */

import { execFileSync } from 'node:child_process';
import { WorkflowValidator } from '../../engine/WorkflowValidator';
import { getWorkflowJsonSchema } from '../../engine/workflowJsonSchema';
import { isCogniPipeError } from '../../errors/CogniPipeError';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes';

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected a JSON Schema object');
  }
  return value as Record<string, unknown>;
}

function propertyMap(value: unknown): Record<string, unknown> {
  return asRecord(asRecord(value).properties);
}

describe('getWorkflowJsonSchema', () => {
  it('returns a draft-07 object schema with the required workflow fields', () => {
    const schema = getWorkflowJsonSchema();

    expect(schema).toMatchObject({
      $schema: expect.stringContaining('draft-07'),
      title: 'CogniPipe workflow',
      type: 'object',
      required: ['name', 'version', 'steps'],
    });
    expect(schema.required).toEqual(['name', 'version', 'steps']);
    expect(schema.additionalProperties).not.toBe(false);
  });

  it('describes step inputs and leaves defaulted config optional in input mode', () => {
    const steps = asRecord(propertyMap(getWorkflowJsonSchema()).steps);
    expect(steps.type).toBe('array');
    expect(steps.minItems).toBe(1);

    const step = asRecord(steps.items);
    expect(step.required).toEqual(['name', 'uses']);
    expect(step.required).not.toContain('config');
    expect(step.additionalProperties).not.toBe(false);

    const stepProperties = propertyMap(step);
    expect(asRecord(stepProperties.name).pattern).toBe('^[a-z][a-z0-9-_]*$');
    expect(asRecord(stepProperties.uses).minLength).toBe(1);
  });

  it('preserves version and retry constraints from the Zod validators', () => {
    const properties = propertyMap(getWorkflowJsonSchema());
    expect(asRecord(properties.version).pattern).toBe('^\\d+\\.\\d+\\.\\d+$');

    const steps = asRecord(properties.steps);
    const step = asRecord(steps.items);
    const retry = asRecord(propertyMap(step).retry);
    const retryProperties = propertyMap(retry);

    expect(asRecord(retryProperties.attempts)).toMatchObject({ minimum: 1, maximum: 10 });
    expect(asRecord(retryProperties.backoff).enum).toEqual(['linear', 'exponential']);
  });

  it('includes author-facing descriptions on every workflow, step, and retry property', () => {
    const schema = getWorkflowJsonSchema();
    const rootProperties = propertyMap(schema);
    const steps = asRecord(rootProperties.steps);
    const stepProperties = propertyMap(asRecord(steps.items));
    const retryProperties = propertyMap(asRecord(stepProperties.retry));

    for (const properties of [rootProperties, stepProperties, retryProperties]) {
      for (const [name, property] of Object.entries(properties)) {
        expect(asRecord(property).description).toEqual(expect.any(String));
        expect((asRecord(property).description as string).length).toBeGreaterThan(0);
        expect(name).not.toBe('');
      }
    }
  });

  it('matches the committed schema artifact independently of build output', () => {
    const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf-8',
    }).trim();
    const committedJson = execFileSync(
      'git',
      ['-C', repoRoot, 'show', 'HEAD:packages/core/schema/workflow.schema.json'],
      { encoding: 'utf-8' },
    );
    const committed = JSON.parse(committedJson) as unknown;

    expect(committed).toEqual(getWorkflowJsonSchema());
  });

  it('is deterministic and produces plain JSON data', () => {
    const first = getWorkflowJsonSchema();
    const second = getWorkflowJsonSchema();

    expect(second).toEqual(first);
    expect(JSON.parse(JSON.stringify(first)) as unknown).toEqual(first);
  });

  it('does not change the validator error code or message when workflow input is invalid', () => {
    const validator = new WorkflowValidator();

    try {
      validator.validate({
        name: 'my-workflow',
        steps: [{ name: 'fetch-data', uses: '@cognipipe/node-http' }],
      });
      throw new Error('Expected validation to fail');
    } catch (error) {
      expect(isCogniPipeError(error)).toBe(true);
      if (isCogniPipeError(error)) {
        expect(error.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect(error.message).toContain('"version"');
      }
    }
  });
});
