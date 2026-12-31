/**
 * @module BaseNode
 *
 * Interfaces and shared types for the BaseNode contract.
 * Lives in @cognipipe/types so that @cognipipe/core's NodeRegistry can type-check
 * node instances without importing from @cognipipe/sdk (which would create a
 * circular dependency: types ← core ← sdk ← core).
 */

import type { IExecutionContext } from './context.types.js';
import type { NodeConfig, NodeOutput } from './node.types.js';

/**
 * Metadata attached to a BaseNode subclass by the @CogniNode() decorator.
 * NodeRegistry reads this to identify and instantiate nodes by type string.
 *
 * Distinct from {@link NodeDefinition} (registry metadata with a required
 * `displayName` field) — CogniNodeMeta only carries what the decorator itself
 * sets on the class.
 */
export interface CogniNodeMeta {
  /**
   * The node's unique type identifier. Must match the node's npm package name.
   * E.g. '@cognipipe/node-http'.
   */
  type: string;

  /**
   * The node package's semantic version string (e.g. '1.0.0').
   * Must satisfy /^\d+\.\d+\.\d+$/ — no v prefix, no pre-release tags.
   */
  version: string;
}

/**
 * The interface NodeRegistry uses to interact with node instances.
 * BaseNode in @cognipipe/sdk implements this. NodeRegistry in @cognipipe/core
 * types against IBaseNode to avoid a circular sdk ↔ core dependency.
 */
export interface IBaseNode {
  /**
   * Runs the node for one workflow step.
   *
   * @param config - The step's config block, with `{{ }}` expressions already resolved.
   * @param ctx - Execution context holding the results of earlier steps.
   * @returns The output stored under this step's name for later steps.
   */
  execute(config: NodeConfig, ctx: IExecutionContext): Promise<NodeOutput>;
  /**
   * Optional hook called before {@link IBaseNode.execute}. If it throws,
   * `execute()` is not called for the step.
   *
   * @param config - The same config that `execute()` will receive.
   * @param ctx - Execution context holding the results of earlier steps.
   */
  beforeExecute?(config: NodeConfig, ctx: IExecutionContext): Promise<void>;
  /**
   * Optional hook called after {@link IBaseNode.execute} succeeds. It is not
   * called if `execute()` throws.
   *
   * @param output - The output that `execute()` returned.
   * @param ctx - Execution context including this step's result.
   */
  afterExecute?(output: NodeOutput, ctx: IExecutionContext): Promise<void>;
}
