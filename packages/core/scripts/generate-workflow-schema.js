/**
 * @module generate-workflow-schema
 *
 * Regenerates the committed JSON Schema artifact from the compiled core source.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getWorkflowJsonSchema } from '../dist/engine/workflowJsonSchema.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const schemaDir = join(__dirname, '..', 'schema');

mkdirSync(schemaDir, { recursive: true });
writeFileSync(
  join(schemaDir, 'workflow.schema.json'),
  `${JSON.stringify(getWorkflowJsonSchema(), null, 2)}\n`,
);
