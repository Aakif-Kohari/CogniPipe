/**
 * @packageDocumentation
 * GitHub integration node for CogniPipe workflows.
 *
 * This module exports the `GitHubNode` class, which lists issues, reads a pull
 * request and posts comments through the GitHub REST API, along with its
 * associated configuration and output types.
 */

export { GitHubNode } from './GitHubNode.js';
export type {
  GitHubConfig,
  GitHubCreateCommentOutput,
  GitHubGetPrOutput,
  GitHubIssueSummary,
  GitHubListIssuesOutput,
  GitHubNodeOutput,
  GitHubPullRequestSummary,
} from './GitHubNode.js';
