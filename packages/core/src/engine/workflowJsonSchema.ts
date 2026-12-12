/**
 * @module workflowJsonSchema
 *
 * JSON Schema generation for editor tooling. The Zod validator remains the
 * source of truth; cross-step refinements are enforced by cognipipe test.
 */

import { z } from 'zod';
import { WorkflowConfigSchema } from './schemas.js';

/**
 * Returns the JSON Schema (draft-07) describing a CogniPipe workflow file.
 *
 * Generated from WorkflowConfigSchema, so it matches the structural rules
 * accepted by WorkflowValidator. Cross-step rules (unique step names and
 * dependsOn references) cannot be expressed in JSON Schema and remain enforced
 * by `cognipipe test`.
 *
 * Input mode is intentional: fields with Zod defaults, such as step config,
 * remain optional because workflow authors may omit them.
 */
export function getWorkflowJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(WorkflowConfigSchema, {
    target: 'draft-7',
    io: 'input',
  }) as Record<string, unknown>;

  return {
    ...schema,
    title: 'CogniPipe workflow',
    description:
      'A CogniPipe workflow definition. Structural fields are validated by the workflow engine; cross-step references are checked by cognipipe test.',
  };
}
