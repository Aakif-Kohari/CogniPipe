/**
 * @packageDocumentation
 * Discord integration node for CogniPipe workflows.
 *
 * This module exports the `SendMessageNode` class, which posts plain-text
 * and rich embed messages through a Discord webhook, along with its
 * configuration and output types.
 */

export { SendMessageNode } from './SendMessageNode.js';
export type {
  SendMessageAllowedMention,
  SendMessageConfig,
  SendMessageEmbed,
  SendMessageNodeOutput,
} from './SendMessageNode.js';
