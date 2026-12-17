import { WorkflowValidator } from '../../engine/WorkflowValidator.js';
import { COGNIPIPE_ERROR_CODES } from '../../errors/errorCodes.js';

const validator = new WorkflowValidator();

function workflowWith(retry: Record<string, unknown>): unknown {
  return {
    name: 'my-workflow',
    version: '1.0.0',
    steps: [{ name: 'post', uses: '@cognipipe/node-http', retry }],
  };
}

describe('retry.onUnknownOutcome validation', () => {
  it.each(['retry', 'stop'])('accepts %s and keeps it', mode => {
    const config = validator.validate(
      workflowWith({ attempts: 2, delayMs: 0, onUnknownOutcome: mode }),
    );

    expect(config.steps[0]?.retry?.onUnknownOutcome).toBe(mode);
  });

  it('rejects any other value', () => {
    expect(() =>
      validator.validate(workflowWith({ attempts: 2, delayMs: 0, onUnknownOutcome: 'maybe' })),
    ).toThrow(expect.objectContaining({ code: COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR }));
  });
});
