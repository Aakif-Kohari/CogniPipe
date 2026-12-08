/**
 * @packageDocumentation
 * GitHub integration node for CogniPipe workflows.
 *
 * This module exports the `GitHubNode` class, which lists issues, reads a pull
 * request, posts comments, and creates or closes issues through the GitHub REST API,
 * along with its associated configuration and output types.
 */

export { GitHubNode } from './GitHubNode.js';
export type {
  GitHubCloseIssueOutput,
  GitHubConfig,
  GitHubCreateCommentOutput,
  GitHubCreateIssueOutput,
  GitHubGetPrOutput,
  GitHubIssueSummary,
  GitHubListIssuesOutput,
  GitHubNodeOutput,
  GitHubPullRequestSummary,
} from './GitHubNode.js';
