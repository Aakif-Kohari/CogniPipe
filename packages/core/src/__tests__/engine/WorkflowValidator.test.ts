import { WorkflowValidator } from '../../engine/WorkflowValidator';
import { CogniPipeError, isCogniPipeError } from '../../errors/CogniPipeError';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes';

const validator = new WorkflowValidator();

/** A minimal valid workflow object used as a baseline across tests. */
const validWorkflow = {
  name: 'my-workflow',
  version: '1.0.0',
  steps: [
    {
      name: 'fetch-data',
      uses: '@cognipipe/node-http',
    },
  ],
};

describe('WorkflowValidator', () => {
  describe('happy path', () => {
    it('returns a typed WorkflowConfig for a minimal valid config (name + version + one step with name + uses)', () => {
      const result = validator.validate(validWorkflow);

      expect(result.name).toBe('my-workflow');
      expect(result.version).toBe('1.0.0');
      expect(result.steps).toHaveLength(1);
      expect(result.steps[0]).toMatchObject({ name: 'fetch-data', uses: '@cognipipe/node-http' });
    });

    it('accepts a full config with all optional fields (description, dependsOn, continueOnError, retry)', () => {
      const input = {
        name: 'my-workflow',
        version: '1.0.0',
        description: 'Fetches data and forwards it downstream',
        steps: [
          {
            name: 'fetch-data',
            uses: '@cognipipe/node-http',
            config: { url: 'https://example.com' },
            dependsOn: [],
            continueOnError: true,
            retry: { attempts: 3, delayMs: 1000, backoff: 'exponential' as const },
          },
        ],
      };

      const result = validator.validate(input);

      expect(result.description).toBe('Fetches data and forwards it downstream');
      expect(result.steps[0].continueOnError).toBe(true);
      expect(result.steps[0].retry).toMatchObject({
        attempts: 3,
        delayMs: 1000,
        backoff: 'exponential',
      });
    });

    it('fills in an empty object for config when the step has no config field (Zod default)', () => {
      const input = {
        ...validWorkflow,
        steps: [{ name: 'fetch-data', uses: '@cognipipe/node-http' }],
      };

      const result = validator.validate(input);

      expect(result.steps[0].config).toEqual({});
    });

    it('accepts a step with config: {} explicitly set', () => {
      const input = {
        ...validWorkflow,
        steps: [{ name: 'fetch-data', uses: '@cognipipe/node-http', config: {} }],
      };

      const result = validator.validate(input);

      expect(result.steps[0].config).toEqual({});
    });

    it('accepts multiple steps in sequence', () => {
      const input = {
        ...validWorkflow,
        steps: [
          { name: 'step-a', uses: '@cognipipe/node-http' },
          { name: 'step-b', uses: '@cognipipe/node-openai' },
          { name: 'step-c', uses: '@cognipipe/node-slack' },
        ],
      };

      const result = validator.validate(input);

      expect(result.steps).toHaveLength(3);
      expect(result.steps.map(s => s.name)).toEqual(['step-a', 'step-b', 'step-c']);
    });

    it('accepts a workflow where description is omitted (it is optional)', () => {
      const input = { name: 'my-workflow', version: '1.0.0', steps: validWorkflow.steps };

      expect(() => validator.validate(input)).not.toThrow();
    });

    it('accepts a step with dependsOn: [] (empty array)', () => {
      const input = {
        ...validWorkflow,
        steps: [{ name: 'fetch-data', uses: '@cognipipe/node-http', dependsOn: [] }],
      };

      const result = validator.validate(input);

      expect(result.steps[0].dependsOn).toEqual([]);
    });

    it('accepts a step where retry.backoff is omitted (it is optional)', () => {
      const input = {
        ...validWorkflow,
        steps: [
          {
            name: 'fetch-data',
            uses: '@cognipipe/node-http',
            retry: { attempts: 3, delayMs: 500 },
          },
        ],
      };

      expect(() => validator.validate(input)).not.toThrow();
    });
  });

  describe('WorkflowConfig top-level failures', () => {
    it('throws with "name" in the message when name is an empty string', () => {
      expect.assertions(4);
      const input = { ...validWorkflow, name: '' };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"name"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'name' });
      }
    });

    it('throws with "name" in the message when the name key is missing entirely', () => {
      expect.assertions(4);
      const input = { version: '1.0.0', steps: validWorkflow.steps };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"name"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'name' });
      }
    });

    it('throws with "version" in the message when version is missing', () => {
      expect.assertions(4);
      const input = { name: 'my-workflow', steps: validWorkflow.steps };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"version"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'version' });
      }
    });

    it('throws with "version" in the message for a two-part version string ("1.0")', () => {
      expect.assertions(4);
      const input = { ...validWorkflow, version: '1.0' };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"version"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'version' });
      }
    });

    it('throws with "version" in the message for a "v"-prefixed version string ("v1.0.0")', () => {
      expect.assertions(4);
      const input = { ...validWorkflow, version: 'v1.0.0' };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"version"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'version' });
      }
    });

    it('throws with "version" in the message for a version with a pre-release tag ("1.0.0-alpha")', () => {
      expect.assertions(4);
      const input = { ...validWorkflow, version: '1.0.0-alpha' };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"version"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'version' });
      }
    });

    it('throws with "steps" in the message when steps is an empty array', () => {
      expect.assertions(4);
      const input = { ...validWorkflow, steps: [] };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps' });
      }
    });

    it('throws with "steps" in the message when steps is missing', () => {
      expect.assertions(4);
      const input = { name: 'my-workflow', version: '1.0.0' };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps' });
      }
    });
  });

  describe('StepConfig failures', () => {
    it('throws with "steps[0].name" and "FetchData" in the message when the step name is uppercase', () => {
      expect.assertions(5);
      const input = {
        ...validWorkflow,
        steps: [{ name: 'FetchData', uses: '@cognipipe/node-http' }],
      };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].name"');
        expect((err as CogniPipeError).message).toContain('FetchData');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].name' });
      }
    });

    it('throws with "steps[0].name" in the message when the step name starts with a digit ("1-fetch")', () => {
      expect.assertions(4);
      const input = {
        ...validWorkflow,
        steps: [{ name: '1-fetch', uses: '@cognipipe/node-http' }],
      };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].name"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].name' });
      }
    });

    it('throws with "steps[0].name" in the message when the step name contains a space ("fetch data")', () => {
      expect.assertions(4);
      const input = {
        ...validWorkflow,
        steps: [{ name: 'fetch data', uses: '@cognipipe/node-http' }],
      };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].name"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].name' });
      }
    });

    it('throws with "steps[0].name" in the message when the step name has mixed case after an underscore ("fetch_Data")', () => {
      expect.assertions(4);
      const input = {
        ...validWorkflow,
        steps: [{ name: 'fetch_Data', uses: '@cognipipe/node-http' }],
      };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].name"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].name' });
      }
    });

    it('throws with "steps[0].name" in the message when the step name is an empty string', () => {
      expect.assertions(5);
      const input = { ...validWorkflow, steps: [{ name: '', uses: '@cognipipe/node-http' }] };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].name"');
        expect((err as CogniPipeError).message).toContain(
          'Step name must not be empty. Use lowercase letters, digits, hyphens or underscores, starting with a letter (e.g. "fetch-data")',
        );
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].name' });
      }
    });

    it('throws with "steps[0].name" in the message when the step name key is missing', () => {
      expect.assertions(4);
      const input = { ...validWorkflow, steps: [{ uses: '@cognipipe/node-http' }] };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].name"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].name' });
      }
    });

    it('throws with "steps[0].uses" in the message when uses is an empty string', () => {
      expect.assertions(5);
      const input = { ...validWorkflow, steps: [{ name: 'fetch-data', uses: '' }] };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].uses"');
        expect((err as CogniPipeError).message).toContain(
          'Step "uses" field must be a non-empty package name, e.g. "@cognipipe/node-http"',
        );
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].uses' });
      }
    });

    it('throws with "steps[0].uses" in the message when the uses key is missing', () => {
      expect.assertions(4);
      const input = { ...validWorkflow, steps: [{ name: 'fetch-data' }] };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].uses"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].uses' });
      }
    });

    it('throws with "steps[1].name" in the message when the second step has an invalid name (array index is correct)', () => {
      expect.assertions(4);
      const input = {
        ...validWorkflow,
        steps: [
          { name: 'step-a', uses: '@cognipipe/node-http' },
          { name: 'BAD', uses: '@cognipipe/node-http' },
        ],
      };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[1].name"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[1].name' });
      }
    });

    it('throws with "steps[0].dependsOn" in the message when dependsOn is an array of numbers instead of strings', () => {
      expect.assertions(4);
      const input = {
        ...validWorkflow,
        steps: [{ name: 'fetch-data', uses: '@cognipipe/node-http', dependsOn: [123] }],
      };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].dependsOn');
        expect(String((err as CogniPipeError).context?.['path'])).toContain('steps[0].dependsOn');
      }
    });
  });

  describe('RetryConfig', () => {
    it('accepts retry.attempts: 1 (minimum boundary — inclusive)', () => {
      const input = {
        ...validWorkflow,
        steps: [
          { name: 'fetch-data', uses: '@cognipipe/node-http', retry: { attempts: 1, delayMs: 0 } },
        ],
      };

      expect(() => validator.validate(input)).not.toThrow();
    });

    it('accepts retry.attempts: 10 (maximum boundary — inclusive)', () => {
      const input = {
        ...validWorkflow,
        steps: [
          { name: 'fetch-data', uses: '@cognipipe/node-http', retry: { attempts: 10, delayMs: 0 } },
        ],
      };

      expect(() => validator.validate(input)).not.toThrow();
    });

    it('accepts retry.delayMs: 0 (minimum boundary — inclusive)', () => {
      const input = {
        ...validWorkflow,
        steps: [
          { name: 'fetch-data', uses: '@cognipipe/node-http', retry: { attempts: 1, delayMs: 0 } },
        ],
      };

      expect(() => validator.validate(input)).not.toThrow();
    });

    it('throws with "steps[0].retry.attempts" in the message when retry.attempts is 0 (below minimum)', () => {
      expect.assertions(4);
      const input = {
        ...validWorkflow,
        steps: [
          { name: 'fetch-data', uses: '@cognipipe/node-http', retry: { attempts: 0, delayMs: 0 } },
        ],
      };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].retry.attempts"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].retry.attempts' });
      }
    });

    it('throws with "steps[0].retry.attempts" in the message when retry.attempts is 11 (above maximum)', () => {
      expect.assertions(4);
      const input = {
        ...validWorkflow,
        steps: [
          { name: 'fetch-data', uses: '@cognipipe/node-http', retry: { attempts: 11, delayMs: 0 } },
        ],
      };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].retry.attempts"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].retry.attempts' });
      }
    });

    it('throws with "steps[0].retry.delayMs" in the message when retry.delayMs is -1', () => {
      expect.assertions(4);
      const input = {
        ...validWorkflow,
        steps: [
          { name: 'fetch-data', uses: '@cognipipe/node-http', retry: { attempts: 1, delayMs: -1 } },
        ],
      };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].retry.delayMs"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].retry.delayMs' });
      }
    });

    it('throws with "steps[0].retry.backoff" in the message when retry.backoff is an invalid enum value ("quadratic")', () => {
      expect.assertions(4);
      const input = {
        ...validWorkflow,
        steps: [
          {
            name: 'fetch-data',
            uses: '@cognipipe/node-http',
            retry: { attempts: 1, delayMs: 0, backoff: 'quadratic' },
          },
        ],
      };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('"steps[0].retry.backoff"');
        expect((err as CogniPipeError).context).toMatchObject({ path: 'steps[0].retry.backoff' });
      }
    });
  });

  describe('input type failures', () => {
    it('throws CogniPipeError — not a raw TypeError or ZodError — for null', () => {
      expect.assertions(2);
      let thrown: unknown;

      try {
        validator.validate(null);
      } catch (err) {
        thrown = err;
      }

      expect(isCogniPipeError(thrown)).toBe(true);
      expect((thrown as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
    });

    it('throws CogniPipeError — not a raw TypeError or ZodError — for undefined', () => {
      expect.assertions(2);
      let thrown: unknown;

      try {
        validator.validate(undefined);
      } catch (err) {
        thrown = err;
      }

      expect(isCogniPipeError(thrown)).toBe(true);
      expect((thrown as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
    });

    it('throws CogniPipeError — not a raw TypeError or ZodError — for a plain string', () => {
      expect.assertions(2);
      let thrown: unknown;

      try {
        validator.validate('not-a-workflow');
      } catch (err) {
        thrown = err;
      }

      expect(isCogniPipeError(thrown)).toBe(true);
      expect((thrown as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
    });

    it('throws CogniPipeError — not a raw TypeError or ZodError — for a number', () => {
      expect.assertions(2);
      let thrown: unknown;

      try {
        validator.validate(42);
      } catch (err) {
        thrown = err;
      }

      expect(isCogniPipeError(thrown)).toBe(true);
      expect((thrown as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
    });

    it('throws CogniPipeError — not a raw TypeError or ZodError — for an array instead of an object', () => {
      expect.assertions(2);
      let thrown: unknown;

      try {
        validator.validate([]);
      } catch (err) {
        thrown = err;
      }

      expect(isCogniPipeError(thrown)).toBe(true);
      expect((thrown as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
    });

    it('throws CogniPipeError — not a raw TypeError or ZodError — for a boolean', () => {
      expect.assertions(2);
      let thrown: unknown;

      try {
        validator.validate(true);
      } catch (err) {
        thrown = err;
      }

      expect(isCogniPipeError(thrown)).toBe(true);
      expect((thrown as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
    });
  });

  describe('Cross-step validation (superRefine)', () => {
    it('rejects duplicate step names', () => {
      expect.assertions(3);
      try {
        validator.validate({
          name: 'test-wf',
          version: '1.0.0',
          steps: [
            { name: 'fetch-data', uses: '@cognipipe/node-http' },
            { name: 'fetch-data', uses: '@cognipipe/node-http' },
          ],
        });
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain('Duplicate step name "fetch-data"');
      }
    });

    it('rejects dangling dependsOn references', () => {
      expect.assertions(3);
      try {
        validator.validate({
          name: 'test-wf',
          version: '1.0.0',
          steps: [{ name: 'step-a', uses: '@cognipipe/node-http', dependsOn: ['missing-step'] }],
        });
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect((err as CogniPipeError).message).toContain(
          'depends on "missing-step" which is not defined',
        );
      }
    });

    it('accepts forward references in dependsOn', () => {
      const config = validator.validate({
        name: 'test-wf',
        version: '1.0.0',
        steps: [
          { name: 'step-a', uses: '@cognipipe/node-http', dependsOn: ['step-b'] },
          { name: 'step-b', uses: '@cognipipe/node-http' },
        ],
      });
      expect(config.steps).toHaveLength(2);
    });
  });

  describe('actionable schema messages', () => {
    const messageCases: Array<{
      scenario: string;
      step: Record<string, unknown>;
      expectedPath: string;
      expectedMessage: string;
    }> = [
      {
        scenario: 'step name is not a string',
        step: { name: 123, uses: '@cognipipe/node-http' },
        expectedPath: 'steps[0].name',
        expectedMessage: 'Step name must be a string',
      },
      {
        scenario: 'step name is empty',
        step: { name: '', uses: '@cognipipe/node-http' },
        expectedPath: 'steps[0].name',
        expectedMessage:
          'Step name must not be empty. Use lowercase letters, digits, hyphens or underscores, starting with a letter (e.g. "fetch-data")',
      },
      {
        scenario: 'uses is empty',
        step: { name: 'fetch-data', uses: '' },
        expectedPath: 'steps[0].uses',
        expectedMessage:
          'Step "uses" field must be a non-empty package name, e.g. "@cognipipe/node-http"',
      },
      {
        scenario: 'dependsOn is not an array',
        step: { name: 'fetch-data', uses: '@cognipipe/node-http', dependsOn: 'step-a' },
        expectedPath: 'steps[0].dependsOn',
        expectedMessage: 'Step dependsOn must be an array of strings',
      },
      {
        scenario: 'dependsOn contains a non-string entry',
        step: { name: 'fetch-data', uses: '@cognipipe/node-http', dependsOn: [123] },
        expectedPath: 'steps[0].dependsOn[0]',
        expectedMessage: 'Step dependsOn entries must be strings',
      },
      {
        scenario: 'retry.attempts is not a number',
        step: {
          name: 'fetch-data',
          uses: '@cognipipe/node-http',
          retry: { attempts: '3', delayMs: 0 },
        },
        expectedPath: 'steps[0].retry.attempts',
        expectedMessage: 'Step retry attempts must be a number',
      },
      {
        scenario: 'retry.attempts is not an integer',
        step: {
          name: 'fetch-data',
          uses: '@cognipipe/node-http',
          retry: { attempts: 2.5, delayMs: 0 },
        },
        expectedPath: 'steps[0].retry.attempts',
        expectedMessage: 'Step retry attempts must be an integer',
      },
      {
        scenario: 'retry.delayMs is not a number',
        step: {
          name: 'fetch-data',
          uses: '@cognipipe/node-http',
          retry: { attempts: 1, delayMs: '100' },
        },
        expectedPath: 'steps[0].retry.delayMs',
        expectedMessage: 'Step retry delay must be a number',
      },
      {
        scenario: 'retry.delayMs is not an integer',
        step: {
          name: 'fetch-data',
          uses: '@cognipipe/node-http',
          retry: { attempts: 1, delayMs: 1.5 },
        },
        expectedPath: 'steps[0].retry.delayMs',
        expectedMessage: 'Step retry delay must be an integer',
      },
      {
        scenario: 'retry.attempts is below 1',
        step: {
          name: 'fetch-data',
          uses: '@cognipipe/node-http',
          retry: { attempts: 0, delayMs: 0 },
        },
        expectedPath: 'steps[0].retry.attempts',
        expectedMessage: 'Step retry attempts must be at least 1 and at most 10',
      },
      {
        scenario: 'retry.attempts is above 10',
        step: {
          name: 'fetch-data',
          uses: '@cognipipe/node-http',
          retry: { attempts: 11, delayMs: 0 },
        },
        expectedPath: 'steps[0].retry.attempts',
        expectedMessage: 'Step retry attempts must be at least 1 and at most 10',
      },
      {
        scenario: 'retry.delayMs is negative',
        step: {
          name: 'fetch-data',
          uses: '@cognipipe/node-http',
          retry: { attempts: 1, delayMs: -1 },
        },
        expectedPath: 'steps[0].retry.delayMs',
        expectedMessage: 'Step retry delay must be at least 0',
      },
      {
        scenario: 'retry.backoff is invalid',
        step: {
          name: 'fetch-data',
          uses: '@cognipipe/node-http',
          retry: { attempts: 1, delayMs: 0, backoff: 'quadratic' },
        },
        expectedPath: 'steps[0].retry.backoff',
        expectedMessage: 'Step retry backoff mode must be linear or exponential',
      },
      {
        scenario: 'dependsOn references an undefined step',
        step: { name: 'fetch-data', uses: '@cognipipe/node-http', dependsOn: ['missing-step'] },
        expectedPath: 'steps[0].dependsOn[0]',
        expectedMessage: 'which is not defined in this workflow',
      },
    ];

    it.each(messageCases)(
      '$scenario → "$expectedMessage"',
      ({ step, expectedPath, expectedMessage }) => {
        let thrown: unknown;
        try {
          validator.validate({ ...validWorkflow, steps: [step] });
        } catch (err) {
          thrown = err;
        }

        expect(isCogniPipeError(thrown)).toBe(true);
        const err = thrown as CogniPipeError;
        expect(err.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect(err.message).toContain(expectedMessage);
        expect(err.message.endsWith('.')).toBe(true);
        expect(err.context).toMatchObject({ path: expectedPath });
        expect(Object.keys(err.toJSON())).toEqual(['name', 'code', 'message', 'context']);
      },
    );
  });

  describe('received value bounding', () => {
    it('bounds a very long received value in both the message and context', () => {
      const longName = `1${'a'.repeat(9_999)}`;
      const input = {
        ...validWorkflow,
        steps: [{ name: longName, uses: '@cognipipe/node-http' }],
      };

      let thrown: unknown;
      try {
        validator.validate(input);
      } catch (err) {
        thrown = err;
      }

      expect(isCogniPipeError(thrown)).toBe(true);
      const err = thrown as CogniPipeError;
      expect(err.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
      expect(err.message).toContain('…');
      expect(err.message).not.toContain(longName);
      expect(err.message.endsWith('.')).toBe(true);
      expect(err.message.length).toBeLessThan(300);
      expect(err.context).toEqual({
        path: 'steps[0].name',
        received: `${longName.slice(0, 80)}… [truncated, 9920 more characters]`,
      });
      expect(Object.keys(err.toJSON())).toEqual(['name', 'code', 'message', 'context']);
      expect(err.toJSON().message).toBe(err.message);
    });

    it('does not truncate a short received value', () => {
      const input = { ...validWorkflow, name: '' };

      let thrown: unknown;
      try {
        validator.validate(input);
      } catch (err) {
        thrown = err;
      }

      const err = thrown as CogniPipeError;
      expect(err.message).toContain('Received: ""');
      expect(err.message).not.toContain('…');
    });
  });

  describe('error structure', () => {
    it('produces a fully-shaped, serialisable CogniPipeError for a representative failure', () => {
      expect.assertions(6);
      // Representative failing input: empty top-level name. Chosen because it produces
      // a non-undefined `received` value, so the full context shape can be asserted.
      const input = { ...validWorkflow, name: '' };

      try {
        validator.validate(input);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect(err instanceof Error).toBe(true);
        expect((err as CogniPipeError).name).toBe('CogniPipeError');
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
        expect(Object.keys((err as CogniPipeError).context ?? {})).toEqual(
          expect.arrayContaining(['path', 'received']),
        );
        expect(() => JSON.stringify((err as CogniPipeError).toJSON())).not.toThrow();
      }
    });
  });
});

describe('WorkflowValidator outputs', () => {
  const withOutputs = (outputs: unknown) => ({ ...validWorkflow, outputs });

  it('accepts a valid outputs block with a description and a default', () => {
    const outputs = {
      summary: { from: 'steps.fetch-data.output.content', description: 'The blurb' },
      'story-url': { from: 'trigger.url', default: 'unknown' },
      whole: { from: 'steps.fetch-data[0]' },
    };

    expect(validator.validate(withOutputs(outputs)).outputs).toEqual(outputs);
  });

  it.each([0, false, null, { a: 1 }])('keeps a default of %p', value => {
    const result = validator.validate(withOutputs({ result: { from: 'trigger', default: value } }));

    expect(result.outputs?.['result']?.default).toEqual(value);
  });

  it.each([
    [
      { summary: { from: 'steps.write-blurb.output' } },
      'outputs.summary.from',
      'Output "summary" reads from step "write-blurb" which is not defined in this workflow',
    ],
    [{ '1bad': { from: 'trigger' } }, 'outputs.1bad', 'Output names must start with'],
    [{ summary: { from: '' } }, 'outputs.summary.from', 'non-empty context path'],
    [{ summary: {} }, 'outputs.summary.from', 'must be a context path string'],
    [[], 'outputs', 'must be an object that maps output names'],
  ])('rejects %j', (outputs, path, message) => {
    expect.assertions(4);
    try {
      validator.validate(withOutputs(outputs));
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      const error = err as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
      expect(error.message).toContain(message);
      expect(error.context?.['path']).toBe(path);
    }
  });
});

describe('WorkflowValidator outputs hardening', () => {
  const messageFor = (outputs: unknown): string => {
    try {
      validator.validate({ ...validWorkflow, outputs });
    } catch (err) {
      return JSON.stringify([(err as CogniPipeError).message, (err as CogniPipeError).context]);
    }
    return 'accepted';
  };

  it('rejects the reserved name __proto__ instead of dropping it', () => {
    expect(messageFor(JSON.parse('{"__proto__":{"from":"trigger"}}'))).toContain('reserved');
  });

  it.each(['{{ trigger.a }}', 'trigger.a }}', ' trigger.a', 'trigger.a '])(
    'rejects the non-plain path %j',
    from => {
      expect(messageFor({ x: { from } })).toContain('plain context path');
    },
  );

  it.each([
    { 'https://user:s3cret@host': { from: 'trigger' } },
    { x: { from: 'steps.https://user:s3cret@host/path' } },
    { x: { from: 'steps.https://user:s3.cret@host/path' } },
  ])('never echoes URL credentials from %j', outputs => {
    const message = messageFor(outputs);

    expect(message).not.toBe('accepted');
    expect(message).not.toContain('s3');
  });

  it('bounds a very long output name in the error path', () => {
    expect(messageFor({ ['x'.repeat(5000)]: {} }).length).toBeLessThan(1000);
  });

  it('redacts URL credentials in an unknown dependsOn entry', () => {
    const steps = [{ name: 'a', uses: 'x', dependsOn: ['https://user:s3cret@host'] }];

    expect(() => validator.validate({ ...validWorkflow, steps })).toThrow('[redacted]');
  });
});

describe('WorkflowValidator output step roots', () => {
  const withFrom = (from: string) => ({ ...validWorkflow, outputs: { x: { from } } });

  it.each(['steps[0].output', 'steps[fetch-data]', 'steps]a'])('rejects %j', from => {
    expect(() => validator.validate(withFrom(from))).toThrow('not with a bracket');
  });

  it.each(['steps', 'steps.fetch-data.output.items[0]', 'stepsCount[0]'])('accepts %j', from => {
    expect(() => validator.validate(withFrom(from))).not.toThrow();
  });
});

describe('WorkflowValidator inputs', () => {
  const withInputs = (inputs: unknown) => ({ ...validWorkflow, inputs });

  it('accepts all three types with description, default, enum and required', () => {
    const inputs = {
      repo: { type: 'string', description: 'owner/name' },
      channel: { type: 'string', enum: ['#ops', '#dev'], default: '#dev' },
      count: { type: 'number', enum: [1, 2], default: 1 },
      dryRun: { type: 'boolean', default: false },
      note: { type: 'string', required: false },
      constructor: { type: 'string', required: true },
    };

    expect(validator.validate(withInputs(inputs)).inputs).toEqual(inputs);
  });

  it('still accepts a workflow with no inputs', () => {
    expect(validator.validate(validWorkflow).inputs).toBeUndefined();
  });

  it.each([
    [{ a: { type: 'string', default: 42 } }, 'inputs.a.default', 'must be a string'],
    [{ a: { type: 'number', default: '42' } }, 'inputs.a.default', 'must be a number'],
    [{ a: { type: 'number', default: Infinity } }, 'inputs.a.default', 'finite number'],
    [{ a: { type: 'boolean', enum: ['true'] } }, 'inputs.a.enum', 'only allowed on string'],
    [{ a: { type: 'string', enum: [] } }, 'inputs.a.enum', 'at least one'],
    [{ a: { type: 'number', enum: ['1'] } }, 'inputs.a.enum[0]', 'type number'],
    [{ a: { type: 'string', enum: [true] } }, 'inputs.a.enum[0]', 'strings or finite numbers'],
    [{ a: { type: 'string', enum: ['x'], default: 'y' } }, 'inputs.a.default', 'one of the values'],
    [{ a: { type: 'string', required: true, default: 'x' } }, 'inputs.a.required', 'Remove one'],
    [{ a: { type: 'text' } }, 'inputs.a.type', 'string, number or boolean'],
    [{ a: 'string' }, 'inputs.a', 'Each input must be an object'],
    [{ '1bad': { type: 'string' } }, 'inputs.1bad', 'Input names must start'],
    [{ 'bad-name': { type: 'string' } }, 'inputs.bad-name', 'Input names must start'],
    [JSON.parse('{"__proto__":{"type":"string"}}'), 'inputs.__proto__', 'reserved'],
    [[], 'inputs', 'must be an object that maps input names'],
  ])('rejects %j', (inputs, path, message) => {
    expect.assertions(4);
    try {
      validator.validate(withInputs(inputs));
    } catch (err) {
      expect(isCogniPipeError(err)).toBe(true);
      const error = err as CogniPipeError;
      expect(error.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
      expect(error.message).toContain(message);
      expect(error.context?.['path']).toBe(path);
    }
  });
});
