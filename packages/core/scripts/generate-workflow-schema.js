/**
 * @module generate-workflow-schema
 *
 * Regenerates the committed JSON Schema artifact from the compiled core source.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format } from 'prettier';
import { getWorkflowJsonSchema } from '../dist/engine/workflowJsonSchema.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const schemaDir = join(__dirname, '..', 'schema');
const schemaPath = join(schemaDir, 'workflow.schema.json');

mkdirSync(schemaDir, { recursive: true });
const json = await format(`${JSON.stringify(getWorkflowJsonSchema(), null, 2)}\\n`, {
  filepath: schemaPath,
});
writeFileSync(schemaPath, json);
