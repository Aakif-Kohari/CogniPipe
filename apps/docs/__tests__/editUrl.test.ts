/**
 * @module editUrl.test
 *
 * Tests for the "Edit this page" link builder.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { editHandWrittenPages } from '../editUrl.ts';

type EditUrlArgs = Parameters<typeof editHandWrittenPages>[0];

const linkFor = (docPath: string) =>
  editHandWrittenPages({ versionDocsDirPath: 'docs', docPath } as EditUrlArgs);

describe('editHandWrittenPages', () => {
  it('links a hand-written page to its source file', () => {
    assert.equal(
      linkFor('concepts/nodes.md'),
      'https://github.com/Aakif-Kohari/CogniPipe/tree/main/apps/docs/docs/concepts/nodes.md',
    );
  });

  it('gives a generated API page no link', () => {
    assert.equal(linkFor('api/index.md'), undefined);
  });

  it('still links a page whose path only starts with the letters "api"', () => {
    assert.match(String(linkFor('api-guide.md')), /api-guide\.md$/);
  });
});
