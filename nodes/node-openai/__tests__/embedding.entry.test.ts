import { EmbeddingNode } from '../src/embedding';

describe('@cognipipe/node-openai/embedding entry', () => {
  it('exports a node whose type is the name it is imported by', () => {
    expect(
      (EmbeddingNode as unknown as { cogniNodeMeta?: { type: string } }).cogniNodeMeta?.type,
    ).toBe('@cognipipe/node-openai/embedding');
  });
});
