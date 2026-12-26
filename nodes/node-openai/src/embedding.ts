/**
 * @module embedding
 *
 * Entry point for `@cognipipe/node-openai/embedding`. `cognipipe run` imports the name in a step's
 * `uses` and needs exactly one node whose `type` equals it, so the second node has its own subpath.
 */
export { EmbeddingNode } from './EmbeddingNode.js';
export type { EmbeddingConfig, EmbeddingNodeConfig, EmbeddingNodeOutput } from './EmbeddingNode.js';
