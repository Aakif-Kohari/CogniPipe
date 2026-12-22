/**
 * Regenerates schema/workflow.schema.json from the Zod WorkflowConfigSchema.
 *
 * Runs as the last step of the package build, after the ESM `tsc` pass has
 * emitted dist/. The committed file is what editors load through the
 * `# yaml-language-server: $schema=...` comment, and a drift test
 * (src/__tests__/engine/workflowJsonSchema.test.ts) fails if it ever differs
 * from the output of getWorkflowJsonSchema().
 *
 * The output is formatted with the repository's own Prettier config, so a
 * build leaves the file exactly as `pnpm format` would and `pnpm format:check`
 * stays green without a separate format step.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';
import { getWorkflowJsonSchema } from '../dist/engine/workflowJsonSchema.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dirname, '..', 'schema');
const outFile = join(outDir, 'workflow.schema.json');

const raw = `${JSON.stringify(getWorkflowJsonSchema(), null, 2)}\n`;
const options = (await resolveConfig(outFile)) ?? {};

mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, await format(raw, { ...options, filepath: outFile }));
