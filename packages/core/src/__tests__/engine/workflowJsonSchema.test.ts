/**
 * @module workflowJsonSchema.test
 *
 * Tests for getWorkflowJsonSchema(): the emitted draft-07 shape, the hover-doc
 * descriptions, determinism, JSON round-tripping, unchanged validation behavior
 * and the drift guard against the committed schema/workflow.schema.json file.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { getWorkflowJsonSchema } from '../../engine/workflowJsonSchema';
import { WorkflowValidator } from '../../engine/WorkflowValidator';
import { CogniPipeError, isCogniPipeError } from '../../errors/CogniPipeError';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes';

/** A JSON Schema node; values stay unknown until a test narrows them. */
type SchemaNode = Record<string, unknown>;

/** Returns `parent.properties[key]`, failing loudly if the schema lacks it. */
function property(parent: SchemaNode, key: string): SchemaNode {
  const found = (parent.properties as Record<string, SchemaNode>)[key];
  if (found === undefined) {
    throw new Error(`Generated schema has no "${key}" property`);
  }
  return found;
}

const schema = getWorkflowJsonSchema();
const steps = property(schema, 'steps');
const stepItem = steps.items as SchemaNode;
const retry = property(stepItem, 'retry');

describe('getWorkflowJsonSchema', () => {
  it('emits a draft-07 object schema with a title and exactly name, version and steps required', () => {
    expect(schema.$schema).toEqual(expect.stringContaining('draft-07'));
    expect(schema.type).toBe('object');
    expect(schema.title).toBe('CogniPipe workflow');
    expect(typeof schema.description).toBe('string');
    expect([...(schema.required as string[])].sort()).toEqual(['name', 'steps', 'version']);
  });

  it('requires at least one step, and a step requires name and uses but not config (input mode)', () => {
    expect(steps.type).toBe('array');
    expect(steps.minItems).toBe(1);
    expect(stepItem.type).toBe('object');
    expect([...(stepItem.required as string[])].sort()).toEqual(['name', 'uses']);
  });

  it('carries the validator regex sources for the step name and the workflow version', () => {
    // Mirrors /^[a-z][a-z0-9-_]*$/ in StepConfigSchema (schemas.ts).
    expect(property(stepItem, 'name').pattern).toBe('^[a-z][a-z0-9-_]*$');
    // Mirrors /^\d+\.\d+\.\d+$/ in WorkflowConfigSchema (schemas.ts).
    expect(property(schema, 'version').pattern).toBe('^\\d+\\.\\d+\\.\\d+$');
  });

  it('bounds retry.attempts to 1..10 and enumerates the backoff modes', () => {
    expect(property(retry, 'attempts').minimum).toBe(1);
    expect(property(retry, 'attempts').maximum).toBe(10);
    expect(property(retry, 'backoff').enum).toEqual(
      expect.arrayContaining(['linear', 'exponential']),
    );
  });

  it('documents every root, step and retry property for editor hover text', () => {
    for (const parent of [schema, stepItem, retry]) {
      const entries = Object.entries(parent.properties as Record<string, SchemaNode>);
      expect(entries.length).toBeGreaterThan(0);
      for (const [key, prop] of entries) {
        expect({
          key,
          hasDescription: typeof prop.description === 'string' && prop.description !== '',
        }).toEqual({
          key,
          hasDescription: true,
        });
      }
    }
  });

  it('matches the committed schema/workflow.schema.json (drift guard)', () => {
    // Jest runs with packages/core as the working directory, and __dirname is
    // not an allowed ESLint global for packages/*, so resolve from process.cwd().
    const committed: unknown = JSON.parse(
      readFileSync(resolve(process.cwd(), 'schema/workflow.schema.json'), 'utf-8'),
    );

    if (!isDeepStrictEqual(committed, getWorkflowJsonSchema())) {
      throw new Error(
        'schema/workflow.schema.json is out of date with WorkflowConfigSchema. ' +
          'Run `pnpm --filter @cognipipe/core build`, then `pnpm format`, and commit the updated file.',
      );
    }
  });

  it('describes behavior the engine actually has (no nonexistent list command, total attempts, continueOnError)', () => {
    expect(property(schema, 'description').description).not.toContain('cognipipe list');
    expect(property(retry, 'attempts').description).toContain('including the first attempt');
    expect(property(stepItem, 'dependsOn').description).toContain('continueOnError: true');
  });

  it('is deterministic: two calls return deep-equal schemas', () => {
    expect(getWorkflowJsonSchema()).toEqual(getWorkflowJsonSchema());
  });

  it('is plain JSON: a stringify/parse round trip returns a deep-equal value', () => {
    const once = getWorkflowJsonSchema();

    expect(JSON.parse(JSON.stringify(once))).toEqual(once);
  });

  it('leaves validation unchanged: an invalid workflow still fails with WORKFLOW_VALIDATION_ERROR', () => {
    expect.assertions(4);
    const invalid = {
      name: 'my-workflow',
      version: '1.0',
      steps: [{ name: 'fetch-data', uses: '@cognipipe/node-http' }],
    };

    try {
      new WorkflowValidator().validate(invalid);
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
      expect((err as CogniPipeError).message).toBe(
        'Workflow validation failed at "version": Workflow "version" must follow semver (e.g. "1.0.0"). Received: "1.0".',
      );
      expect((err as CogniPipeError).context).toMatchObject({ path: 'version' });
    }
  });
});
