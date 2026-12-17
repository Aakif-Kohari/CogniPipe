import { WorkflowValidator } from '../../engine/WorkflowValidator';
import { MAX_RECEIVED_STRING_CHARS } from '../../errors/redaction';
import { CogniPipeError, isCogniPipeError } from '../../errors/CogniPipeError';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes';

const validator = new WorkflowValidator();

const validWorkflow = {
  name: 'my-workflow',
  version: '1.0.0',
  steps: [{ name: 'fetch-data', uses: '@cognipipe/node-http' }],
};

/** Runs an invalid input through validate() and returns the thrown CogniPipeError. */
function validationError(input: unknown): CogniPipeError {
  let thrown: unknown;
  try {
    validator.validate(input);
  } catch (err) {
    thrown = err;
  }
  expect(isCogniPipeError(thrown)).toBe(true);
  return thrown as CogniPipeError;
}

describe('WorkflowValidator — bounded context.received', () => {
  it('excerpts a long rejected string in both the message and context', () => {
    const secret = `sk-${'z'.repeat(400)}`;
    const err = validationError({ ...validWorkflow, version: secret });

    expect(err.code).toBe(COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR);
    expect(err.context).toMatchObject({ path: 'version' });
    expect(typeof err.context?.['received']).toBe('string');
    expect(err.context?.['received'] as string).toContain(
      `[truncated, ${secret.length - MAX_RECEIVED_STRING_CHARS} more characters]`,
    );
    expect(err.message).not.toContain(secret);
  });

  it('reduces a rejected object to a type summary instead of copying its values', () => {
    const err = validationError({ ...validWorkflow, steps: { token: 'super-secret' } });

    expect(err.context?.['received']).toBe('[Object]');
    expect(JSON.stringify(err.toJSON())).not.toContain('super-secret');
  });

  it('reduces a rejected array to its length', () => {
    const err = validationError({ ...validWorkflow, name: ['a', 'b', 'c'] });

    expect(err.context?.['received']).toBe('[Array(length=3)]');
  });

  it('still echoes a short rejected string verbatim', () => {
    const err = validationError({
      ...validWorkflow,
      steps: [{ name: 'FetchData', uses: '@cognipipe/node-http' }],
    });

    expect(err.context?.['received']).toBe('FetchData');
    expect(err.message).toContain('FetchData');
  });

  it('omits the Received suffix when the failing key is absent', () => {
    const err = validationError({ name: 'my-workflow', steps: validWorkflow.steps });

    expect(err.context?.['received']).toBeUndefined();
    expect(err.message).not.toContain('Received:');
  });

  it('produces a fully JSON-serialisable error', () => {
    const err = validationError({ ...validWorkflow, version: 'v'.repeat(300) });

    expect(() => JSON.stringify(err.toJSON())).not.toThrow();
  });
});
