/**
 * @module GitHubNode.test
 *
 * Unit tests for GitHubNode. Every GitHub call is mocked through `global.fetch` —
 * no test touches the network. Error tests follow the repo's canonical pattern:
 * `expect.assertions(N)` + try/catch + `isCogniPipeError(err)` + `.code` + `.message`.
 */

import { GitHubNode } from '../src/index';
import type {
  GitHubCreateCommentOutput,
  GitHubGetPrOutput,
  GitHubIssueSummary,
  GitHubListIssuesOutput,
} from '../src/index';
import { CogniPipeError, isCogniPipeError, COGNIPIPE_ERROR_CODES } from '@cognipipe/core';
import type { IExecutionContext, NodeConfig } from '@cognipipe/types';
import { URL } from 'node:url';
import { inspect } from 'node:util';

const ORIGINAL_ENV = process.env;
const mockCtx = {} as IExecutionContext;
const TEST_TOKEN = 'ghp_never_leak_this_token_123';

const listConfig = { action: 'list-issues', repo: 'acme/widgets' } as NodeConfig;
const prConfig = { action: 'get-pr', repo: 'acme/widgets', number: 42 } as NodeConfig;
const commentConfig = {
  action: 'create-comment',
  repo: 'acme/widgets',
  issueNumber: 7,
  body: 'LGTM!',
} as NodeConfig;

const rawIssue = {
  number: 7,
  title: 'Fix the flux capacitor',
  state: 'open',
  html_url: 'https://github.com/acme/widgets/issues/7',
  user: { login: 'octocat' },
  labels: [{ name: 'bug' }, { name: 'help wanted' }],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  body: 'It breaks at 88mph',
};

const rawClosedIssue = {
  number: 8,
  title: 'Ship the launch checklist',
  state: 'closed',
  html_url: 'https://github.com/acme/widgets/issues/8',
  user: { login: 'hubot' },
  labels: [],
  created_at: '2026-02-01T00:00:00Z',
  updated_at: '2026-02-02T00:00:00Z',
  body: null,
};

const rawPullRequest = {
  number: 42,
  title: 'Add turbo mode',
  state: 'closed',
  draft: false,
  merged: true,
  user: { login: 'octocat' },
  html_url: 'https://github.com/acme/widgets/pull/42',
  body: null,
  base: { ref: 'main' },
  head: { ref: 'feat/turbo' },
  additions: 120,
  deletions: 30,
  changed_files: 9,
  created_at: '2026-03-01T00:00:00Z',
  updated_at: '2026-03-02T00:00:00Z',
};

const rawComment = {
  id: 123456,
  html_url: 'https://github.com/acme/widgets/issues/7#issuecomment-123456',
  created_at: '2026-03-03T00:00:00Z',
};

/** 2026-01-01T00:00:00.000Z, as GitHub reports it in `x-ratelimit-reset` (epoch seconds). */
const RESET_EPOCH_SECONDS = 1_767_225_600;
const RESET_ISO = new Date(RESET_EPOCH_SECONDS * 1000).toISOString();

interface MockResponseInit {
  status?: number;
  headers?: Record<string, string>;
  /** Overrides the text body; defaults to the JSON-serialized `body`. */
  text?: string;
}

/** Makes the next fetch resolve with a response whose `ok` follows its status. */
function mockFetch(body: unknown, init: MockResponseInit = {}): void {
  const { status = 200, headers = {}, text } = init;
  global.fetch = jest.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
    text: async () => text ?? JSON.stringify(body),
  } as unknown as Response);
}

/** Parses the first fetch call so tests can assert on the URL, method, headers, body and signal. */
function firstFetchCall(): {
  url: URL;
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal };
} {
  const [rawUrl, init] = (global.fetch as jest.Mock).mock.calls[0] as [
    string,
    { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
  ];
  return { url: new URL(rawUrl), init };
}

/** Everything a thrown error could leak a secret through, including what structured loggers print. */
function serializeError(err: CogniPipeError): string {
  const fields = JSON.stringify({
    message: err.message,
    context: err.context,
    cause: err.cause instanceof Error ? err.cause.message : err.cause,
  });
  return `${fields}\n${inspect(err, { depth: null })}`;
}

describe('GitHubNode', () => {
  let node: GitHubNode;

  beforeEach(() => {
    node = new GitHubNode();
    process.env = { ...ORIGINAL_ENV, GITHUB_TOKEN: TEST_TOKEN };
    jest.resetAllMocks();
    global.fetch = jest.fn();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  // ---------------------------------------------------------------------------
  // list-issues
  // ---------------------------------------------------------------------------

  describe('list-issues', () => {
    it('requests the correct URL, query string and headers', async () => {
      mockFetch([rawIssue]);

      await node.execute(
        { ...listConfig, state: 'all', labels: ['a', 'b'], perPage: 50, page: 2 } as NodeConfig,
        mockCtx,
      );

      const { url, init } = firstFetchCall();
      expect(url.origin + url.pathname).toBe('https://api.github.com/repos/acme/widgets/issues');
      expect(url.searchParams.get('state')).toBe('all');
      expect(url.searchParams.get('labels')).toBe('a,b');
      expect(url.searchParams.get('per_page')).toBe('50');
      expect(url.searchParams.get('page')).toBe('2');
      expect(init.method).toBe('GET');
      expect(init.body).toBeUndefined();
      expect(init.headers).toMatchObject({
        Authorization: `Bearer ${TEST_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'cognipipe-node-github',
      });
      expect(init.headers['Content-Type']).toBeUndefined();
    });

    it('applies the defaults: state=open, per_page=30, page=1 and no labels parameter', async () => {
      mockFetch([rawIssue]);

      await node.execute(listConfig, mockCtx);

      const { url } = firstFetchCall();
      expect(url.searchParams.get('state')).toBe('open');
      expect(url.searchParams.get('per_page')).toBe('30');
      expect(url.searchParams.get('page')).toBe('1');
      expect(url.searchParams.has('labels')).toBe(false);
    });

    it('omits the labels parameter for an empty labels array', async () => {
      mockFetch([rawIssue]);

      await node.execute({ ...listConfig, labels: [] } as NodeConfig, mockCtx);

      expect(firstFetchCall().url.searchParams.has('labels')).toBe(false);
    });

    it('maps issues, counts them and formats the text digest', async () => {
      mockFetch([rawIssue, rawClosedIssue]);

      const result = (await node.execute(listConfig, mockCtx)) as GitHubListIssuesOutput;

      expect(result.action).toBe('list-issues');
      expect(result.count).toBe(2);
      expect(result.text).toBe(
        '#7 [open] Fix the flux capacitor\n#8 [closed] Ship the launch checklist',
      );
      expect(result.issues).toEqual([
        {
          number: 7,
          title: 'Fix the flux capacitor',
          state: 'open',
          url: 'https://github.com/acme/widgets/issues/7',
          author: 'octocat',
          labels: ['bug', 'help wanted'],
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-02T00:00:00Z',
          body: 'It breaks at 88mph',
        },
        {
          number: 8,
          title: 'Ship the launch checklist',
          state: 'closed',
          url: 'https://github.com/acme/widgets/issues/8',
          author: 'hubot',
          labels: [],
          createdAt: '2026-02-01T00:00:00Z',
          updatedAt: '2026-02-02T00:00:00Z',
          body: null,
        },
      ]);
    });

    it('filters out pull requests and counts only the issues left', async () => {
      mockFetch([
        rawIssue,
        {
          ...rawIssue,
          number: 9,
          title: 'Actually a pull request',
          pull_request: { url: 'https://api.github.com/repos/acme/widgets/pulls/9' },
        },
        rawClosedIssue,
      ]);

      const result = (await node.execute(listConfig, mockCtx)) as GitHubListIssuesOutput;

      expect(result.count).toBe(2);
      expect(result.issues.map(issue => issue.number)).toEqual([7, 8]);
      expect(result.text).not.toContain('#9');
    });

    it('returns count 0 and an empty text for an empty array', async () => {
      mockFetch([]);

      const result = (await node.execute(listConfig, mockCtx)) as GitHubListIssuesOutput;

      expect(result.issues).toEqual([]);
      expect(result.count).toBe(0);
      expect(result.text).toBe('');
    });

    it('returns count 0 and an empty text when every item is a pull request', async () => {
      mockFetch([{ ...rawIssue, pull_request: {} }]);

      const result = (await node.execute(listConfig, mockCtx)) as GitHubListIssuesOutput;

      expect(result.count).toBe(0);
      expect(result.text).toBe('');
    });

    it('keeps a null body as null and treats an absent body as null', async () => {
      const { body: _omitted, ...issueWithoutBody } = rawIssue;
      mockFetch([rawClosedIssue, issueWithoutBody]);

      const result = (await node.execute(listConfig, mockCtx)) as GitHubListIssuesOutput;

      expect(result.issues.map((issue: GitHubIssueSummary) => issue.body)).toEqual([null, null]);
    });

    it('reports a deleted account (user: null) as "ghost" instead of failing the whole list', async () => {
      mockFetch([{ ...rawIssue, user: null }]);

      const result = (await node.execute(listConfig, mockCtx)) as GitHubListIssuesOutput;

      expect(result.issues[0]?.author).toBe('ghost');
    });

    it('accepts labels sent as plain strings as well as objects', async () => {
      mockFetch([{ ...rawIssue, labels: ['bug', { name: 'help wanted' }] }]);

      const result = (await node.execute(listConfig, mockCtx)) as GitHubListIssuesOutput;

      expect(result.issues[0]?.labels).toEqual(['bug', 'help wanted']);
    });
  });

  // ---------------------------------------------------------------------------
  // get-pr
  // ---------------------------------------------------------------------------

  describe('get-pr', () => {
    it('requests the pulls endpoint and maps every field', async () => {
      mockFetch(rawPullRequest);

      const result = (await node.execute(prConfig, mockCtx)) as GitHubGetPrOutput;

      const { url, init } = firstFetchCall();
      expect(url.origin + url.pathname).toBe('https://api.github.com/repos/acme/widgets/pulls/42');
      expect(url.search).toBe('');
      expect(init.method).toBe('GET');
      expect(init.headers['Content-Type']).toBeUndefined();
      expect(result.action).toBe('get-pr');
      expect(result.pullRequest).toEqual({
        number: 42,
        title: 'Add turbo mode',
        state: 'closed',
        draft: false,
        merged: true,
        author: 'octocat',
        url: 'https://github.com/acme/widgets/pull/42',
        body: null,
        baseRef: 'main',
        headRef: 'feat/turbo',
        additions: 120,
        deletions: 30,
        changedFiles: 9,
        createdAt: '2026-03-01T00:00:00Z',
        updatedAt: '2026-03-02T00:00:00Z',
      });
    });

    it('keeps a string body and the draft flag', async () => {
      mockFetch({ ...rawPullRequest, draft: true, merged: false, body: 'Work in progress' });

      const result = (await node.execute(prConfig, mockCtx)) as GitHubGetPrOutput;

      expect(result.pullRequest.draft).toBe(true);
      expect(result.pullRequest.merged).toBe(false);
      expect(result.pullRequest.body).toBe('Work in progress');
    });
  });

  // ---------------------------------------------------------------------------
  // create-comment
  // ---------------------------------------------------------------------------

  describe('create-comment', () => {
    it('POSTs { body } to the issue comments endpoint and returns id, url and createdAt on 201', async () => {
      mockFetch(rawComment, { status: 201 });

      const result = (await node.execute(commentConfig, mockCtx)) as GitHubCreateCommentOutput;

      const { url, init } = firstFetchCall();
      expect(url.origin + url.pathname).toBe(
        'https://api.github.com/repos/acme/widgets/issues/7/comments',
      );
      expect(init.method).toBe('POST');
      expect(init.headers['Content-Type']).toBe('application/json');
      expect(init.headers).toMatchObject({
        Authorization: `Bearer ${TEST_TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'cognipipe-node-github',
      });
      expect(JSON.parse(init.body ?? '')).toEqual({ body: 'LGTM!' });
      expect(result).toEqual({
        action: 'create-comment',
        id: 123456,
        url: 'https://github.com/acme/widgets/issues/7#issuecomment-123456',
        createdAt: '2026-03-03T00:00:00Z',
      });
    });

    it('accepts a body of exactly 65536 characters', async () => {
      mockFetch(rawComment, { status: 201 });

      await node.execute({ ...commentConfig, body: 'x'.repeat(65_536) } as NodeConfig, mockCtx);

      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  // ---------------------------------------------------------------------------
  // baseUrl, tokenEnv, metadata, timers
  // ---------------------------------------------------------------------------

  describe('shared behaviour', () => {
    it('supports a GitHub Enterprise Server baseUrl', async () => {
      mockFetch([rawIssue]);

      await node.execute(
        { ...listConfig, baseUrl: 'https://ghe.example.com/api/v3' } as NodeConfig,
        mockCtx,
      );

      const { url } = firstFetchCall();
      expect(url.origin + url.pathname).toBe(
        'https://ghe.example.com/api/v3/repos/acme/widgets/issues',
      );
    });

    it('does not double the slash when baseUrl ends with "/"', async () => {
      mockFetch(rawPullRequest);

      await node.execute(
        { ...prConfig, baseUrl: 'https://ghe.example.com/api/v3/' } as NodeConfig,
        mockCtx,
      );

      const { url } = firstFetchCall();
      expect(url.origin + url.pathname).toBe(
        'https://ghe.example.com/api/v3/repos/acme/widgets/pulls/42',
      );
    });

    it('reads the token from a custom tokenEnv', async () => {
      process.env.MY_GH_TOKEN = 'custom-gh-token';
      mockFetch([rawIssue]);

      await node.execute({ ...listConfig, tokenEnv: 'MY_GH_TOKEN' } as NodeConfig, mockCtx);

      expect(firstFetchCall().init.headers.Authorization).toBe('Bearer custom-gh-token');
    });

    it('exposes cogniNodeMeta.type as @cognipipe/node-github', () => {
      expect(
        (GitHubNode as unknown as { cogniNodeMeta?: { type: string } }).cogniNodeMeta?.type,
      ).toBe('@cognipipe/node-github');
    });

    it('clears the request timeout after a successful response', async () => {
      jest.useFakeTimers();
      mockFetch([rawIssue]);

      await node.execute(listConfig, mockCtx);

      expect(jest.getTimerCount()).toBe(0);
    });

    it('clears the request timeout after a failed response', async () => {
      expect.assertions(2);
      jest.useFakeTimers();
      mockFetch({ message: 'Not Found' }, { status: 404 });

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
      }

      expect(jest.getTimerCount()).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // Config validation — NODE_CONFIG_INVALID, and fetch is never called
  // ---------------------------------------------------------------------------

  describe('config validation', () => {
    it('throws NODE_CONFIG_INVALID when action is missing', async () => {
      expect.assertions(4);

      try {
        await node.execute({ repo: 'acme/widgets' } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('action');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('throws NODE_CONFIG_INVALID for an unknown action and lists the valid ones', async () => {
      expect.assertions(5);

      try {
        await node.execute({ ...listConfig, action: 'delete-repo' } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('action');
        expect((err as CogniPipeError).message).toContain('create-comment');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it.each(['nope', 'a/b/c', '../x', './x', 'a/..', '..', 'a/b c', '/a', 'a/'])(
      'throws NODE_CONFIG_INVALID for repo %j',
      async repo => {
        expect.assertions(4);

        try {
          await node.execute({ ...listConfig, repo } as NodeConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
          expect((err as CogniPipeError).message).toContain('repo');
        }

        expect(global.fetch).not.toHaveBeenCalled();
      },
    );

    it('throws NODE_CONFIG_INVALID when repo is missing', async () => {
      expect.assertions(4);

      try {
        await node.execute({ action: 'list-issues' } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('repo');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it.each([0, 101, 1.5])('throws NODE_CONFIG_INVALID for perPage %s', async perPage => {
      expect.assertions(4);

      try {
        await node.execute({ ...listConfig, perPage } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('perPage');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('throws NODE_CONFIG_INVALID for page 0', async () => {
      expect.assertions(4);

      try {
        await node.execute({ ...listConfig, page: 0 } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('page');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('throws NODE_CONFIG_INVALID for an unknown state', async () => {
      expect.assertions(4);

      try {
        await node.execute({ ...listConfig, state: 'merged' } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('state');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it.each([0, -1, 1.5])('throws NODE_CONFIG_INVALID for get-pr number %s', async number => {
      expect.assertions(4);

      try {
        await node.execute({ ...prConfig, number } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('number');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it.each([0, 2.5])(
      'throws NODE_CONFIG_INVALID for create-comment issueNumber %s',
      async issueNumber => {
        expect.assertions(4);

        try {
          await node.execute({ ...commentConfig, issueNumber } as NodeConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
          expect((err as CogniPipeError).message).toContain('issueNumber');
        }

        expect(global.fetch).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['empty', ''],
      ['longer than 65536 characters', 'x'.repeat(65_537)],
    ])('throws NODE_CONFIG_INVALID for a comment body that is %s', async (_label, body) => {
      expect.assertions(4);

      try {
        await node.execute({ ...commentConfig, body } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('body');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('throws NODE_CONFIG_INVALID for a non-https baseUrl', async () => {
      expect.assertions(5);

      try {
        await node.execute(
          { ...listConfig, baseUrl: 'http://ghe.example.com/api/v3' } as NodeConfig,
          mockCtx,
        );
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('https');
        expect((err as CogniPipeError).message).not.toContain(TEST_TOKEN);
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('throws NODE_CONFIG_INVALID for a baseUrl that is not a URL', async () => {
      expect.assertions(4);

      try {
        await node.execute({ ...listConfig, baseUrl: 'not-a-url' } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('baseUrl');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('does not echo a malformed baseUrl that contains credentials, in the message or the context', async () => {
      expect.assertions(4);

      try {
        await node.execute(
          { ...listConfig, baseUrl: 'https://user:s3cret@ghe.exa mple.com' } as NodeConfig,
          mockCtx,
        );
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect(serializeError(err as CogniPipeError)).not.toContain('s3cret');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('throws NODE_CONFIG_INVALID naming the variable when GITHUB_TOKEN is unset, without calling fetch', async () => {
      expect.assertions(5);
      delete process.env.GITHUB_TOKEN;

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('GITHUB_TOKEN');
        expect((err as CogniPipeError).message).not.toContain(TEST_TOKEN);
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('throws NODE_CONFIG_INVALID naming a custom tokenEnv when that variable is unset', async () => {
      expect.assertions(5);
      delete process.env.MISSING_GH_VAR;

      try {
        await node.execute({ ...listConfig, tokenEnv: 'MISSING_GH_VAR' } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('MISSING_GH_VAR');
        expect((err as CogniPipeError).message).not.toContain('GITHUB_TOKEN');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('treats an empty token variable as unset', async () => {
      expect.assertions(4);
      process.env.GITHUB_TOKEN = '';

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('GITHUB_TOKEN');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('throws NODE_CONFIG_INVALID, naming the variable but never its value, when the token contains a line break', async () => {
      expect.assertions(6);
      process.env.GITHUB_TOKEN = 'secretpart1\nsecretpart2';

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('GITHUB_TOKEN');
        expect((err as CogniPipeError).message).not.toContain('secretpart1');
        expect((err as CogniPipeError).message).not.toContain('secretpart2');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('trims surrounding whitespace from the token before sending it', async () => {
      process.env.GITHUB_TOKEN = `  ${TEST_TOKEN}\n`;
      mockFetch([rawIssue]);

      await node.execute(listConfig, mockCtx);

      expect(firstFetchCall().init.headers.Authorization).toBe(`Bearer ${TEST_TOKEN}`);
    });

    it('treats an inherited property name as an unset token variable, not a crash', async () => {
      expect.assertions(4);
      Reflect.deleteProperty(process.env, 'toString');

      try {
        await node.execute({ ...listConfig, tokenEnv: 'toString' } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('toString');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('still reads a variable literally named toString when it is set', async () => {
      process.env.toString = 'ghp_real_value'; // own property
      mockFetch([rawIssue]);

      await node.execute({ ...listConfig, tokenEnv: 'toString' } as NodeConfig, mockCtx);

      expect(firstFetchCall().init.headers.Authorization).toBe('Bearer ghp_real_value');
    });

    it.each([
      'https://user:s3cret@ghe.example.com/api/v3',
      'http://user:s3cret@ghe.example.com/api/v3',
    ])('rejects credentials in baseUrl without echoing them (%s)', async baseUrl => {
      expect.assertions(5);

      try {
        await node.execute({ ...listConfig, baseUrl } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
        expect((err as CogniPipeError).message).toContain('baseUrl');
        expect(serializeError(err as CogniPipeError)).not.toContain('s3cret');
      }

      expect(global.fetch).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // HTTP failures — STEP_EXECUTION_FAILED
  // ---------------------------------------------------------------------------

  describe('HTTP errors', () => {
    it('throws STEP_EXECUTION_FAILED naming the token variable on 401', async () => {
      expect.assertions(5);
      mockFetch({ message: 'Bad credentials' }, { status: 401 });

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('401');
        expect((err as CogniPipeError).message).toContain('GITHUB_TOKEN');
      }

      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('names a custom tokenEnv in the 401 message', async () => {
      expect.assertions(3);
      process.env.MY_GH_TOKEN = 'custom-gh-token';
      mockFetch({ message: 'Bad credentials' }, { status: 401 });

      try {
        await node.execute({ ...listConfig, tokenEnv: 'MY_GH_TOKEN' } as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).message).toContain('MY_GH_TOKEN');
        expect((err as CogniPipeError).message).not.toContain('custom-gh-token');
      }
    });

    it('throws STEP_EXECUTION_FAILED that mentions private-repo access on 404', async () => {
      expect.assertions(6);
      mockFetch({ message: 'Not Found' }, { status: 404 });

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('404');
        expect((err as CogniPipeError).message).toContain('acme/widgets');
        expect((err as CogniPipeError).message).toContain('private');
        expect((err as CogniPipeError).message).toContain('can also mean');
      }
    });

    it.each([403, 429])(
      'throws STEP_EXECUTION_FAILED with the reset time as ISO 8601 on %s with x-ratelimit-remaining: 0',
      async status => {
        expect.assertions(4);
        mockFetch(
          { message: 'API rate limit exceeded' },
          {
            status,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(RESET_EPOCH_SECONDS),
            },
          },
        );

        try {
          await node.execute(listConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain(String(status));
          expect((err as CogniPipeError).message).toContain(RESET_ISO);
        }
      },
    );

    it('says the reset time is unknown when x-ratelimit-reset is missing', async () => {
      expect.assertions(4);
      mockFetch(
        { message: 'API rate limit exceeded' },
        { status: 403, headers: { 'x-ratelimit-remaining': '0' } },
      );

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('unknown time');
        expect((err as CogniPipeError).message).not.toContain('1970');
      }
    });

    it('says the reset time is unknown when x-ratelimit-reset is not a number', async () => {
      expect.assertions(3);
      mockFetch(
        { message: 'API rate limit exceeded' },
        {
          status: 429,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': 'soon' },
        },
      );

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('unknown time');
      }
    });

    it.each([
      [403, { 'x-ratelimit-remaining': '42', 'retry-after': '120' }],
      [429, { 'retry-after': '120' }],
    ])(
      'reports Retry-After as the wait for a secondary rate limit (HTTP %s)',
      async (status, headers) => {
        expect.assertions(5);
        mockFetch({ message: 'You have exceeded a secondary rate limit' }, { status, headers });

        try {
          await node.execute(listConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain(String(status));
          expect((err as CogniPipeError).message).toContain('120 seconds');
          expect((err as CogniPipeError).context).toMatchObject({ status, retryAfterSeconds: 120 });
        }
      },
    );

    it('does not treat an invalid Retry-After as a rate limit', async () => {
      expect.assertions(4);
      mockFetch(
        { message: 'Resource not accessible by personal access token' },
        { status: 403, headers: { 'x-ratelimit-remaining': '4999', 'retry-after': 'soon' } },
      );

      try {
        await node.execute(commentConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('Resource not accessible');
        expect((err as CogniPipeError).message).not.toContain('rate limit');
      }
    });

    it.each([
      ['empty', ''],
      ['outside the Date range', '8640000000001'],
      ['zero', '0'],
      ['not a plain integer', '1e3'],
    ])(
      'keeps the status and reports an unknown reset time when x-ratelimit-reset is %s',
      async (_label, reset) => {
        expect.assertions(5);
        mockFetch(
          { message: 'API rate limit exceeded' },
          { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset } },
        );

        try {
          await node.execute(listConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain('403');
          expect((err as CogniPipeError).message).toContain('unknown time');
          expect((err as CogniPipeError).message).not.toContain('1970');
        }
      },
    );

    it("treats a 403 that is not a rate limit as a generic failure carrying GitHub's message", async () => {
      expect.assertions(5);
      mockFetch(
        { message: 'Resource not accessible by personal access token' },
        { status: 403, headers: { 'x-ratelimit-remaining': '4999' } },
      );

      try {
        await node.execute(commentConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('403');
        expect((err as CogniPipeError).message).toContain('Resource not accessible');
        expect((err as CogniPipeError).message).not.toContain('rate limit');
      }
    });

    it("includes GitHub's message on 422", async () => {
      expect.assertions(4);
      mockFetch({ message: 'Validation Failed', errors: [] }, { status: 422 });

      try {
        await node.execute(commentConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('422');
        expect((err as CogniPipeError).message).toContain('Validation Failed');
      }
    });

    it('falls back to the raw text on a 422 whose body is not JSON', async () => {
      expect.assertions(3);
      mockFetch(null, { status: 422, text: 'plain error text' });

      try {
        await node.execute(commentConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('plain error text');
      }
    });

    it('falls back to the raw text when a JSON error body has no message', async () => {
      expect.assertions(3);
      mockFetch(null, { status: 500, text: '{"oops":true}' });

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('{"oops":true}');
      }
    });

    it('throws STEP_EXECUTION_FAILED with the status on 500', async () => {
      expect.assertions(4);
      mockFetch({ message: 'Server Error' }, { status: 500 });

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('500');
        expect((err as CogniPipeError).message).toContain('Server Error');
      }
    });

    it('still reports the status when the error body cannot be read', async () => {
      expect.assertions(3);
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 502,
        headers: new Headers(),
        json: async () => ({}),
        text: async () => {
          throw new Error('socket hang up');
        },
      } as unknown as Response);

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('502');
      }
    });

    it('throws STEP_EXECUTION_FAILED when create-comment receives 200 instead of 201', async () => {
      expect.assertions(5);
      mockFetch(rawComment, { status: 200 });

      try {
        await node.execute(commentConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('200');
        expect((err as CogniPipeError).message).toContain('201');
      }

      expect(firstFetchCall().init.signal?.aborted).toBe(true);
    });

    it('reports a one-second Retry-After wait in the singular', async () => {
      expect.assertions(4);
      mockFetch(
        { message: 'You have exceeded a secondary rate limit' },
        { status: 429, headers: { 'retry-after': '1' } },
      );

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).message).toContain('wait 1 second before retrying');
        expect((err as CogniPipeError).message).not.toContain('1 seconds');
        expect((err as CogniPipeError).context).toMatchObject({
          status: 429,
          retryAfterSeconds: 1,
        });
      }
    });

    it('does not treat a zero Retry-After as a rate limit', async () => {
      expect.assertions(4);
      mockFetch(
        { message: 'Resource not accessible by personal access token' },
        { status: 403, headers: { 'x-ratelimit-remaining': '4999', 'retry-after': '0' } },
      );

      try {
        await node.execute(commentConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('Resource not accessible');
        expect((err as CogniPipeError).message).not.toContain('rate limit');
      }
    });

    it.each([
      ['60', 'wait 60 seconds and the quota resets at'],
      ['1', 'wait 1 second and the quota resets at'],
    ])(
      'reports both deadlines when Retry-After is %s and the quota reset is present',
      async (retryAfter, phrase) => {
        expect.assertions(5);
        mockFetch(
          { message: 'API rate limit exceeded' },
          {
            status: 429,
            headers: {
              'retry-after': retryAfter,
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(RESET_EPOCH_SECONDS),
            },
          },
        );

        try {
          await node.execute(listConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain(phrase);
          expect((err as CogniPipeError).message).toContain(RESET_ISO);
          expect((err as CogniPipeError).context).toMatchObject({
            retryAfterSeconds: Number(retryAfter),
            rateLimitResetAt: RESET_ISO,
          });
        }
      },
    );

    it('gives retry guidance for a secondary rate limit with no timing headers', async () => {
      expect.assertions(4);
      mockFetch(
        {
          message:
            'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.',
        },
        { status: 403, headers: { 'x-ratelimit-remaining': '4999' } },
      );

      try {
        await node.execute(commentConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).message).toContain('at least one minute');
        expect((err as CogniPipeError).context).toMatchObject({
          status: 403,
          minimumWaitSeconds: 60,
        });
        expect(global.fetch).toHaveBeenCalledTimes(1);
      }
    });

    it('gives the one-minute guidance for a secondary limit even when the quota is exhausted with no reset', async () => {
      expect.assertions(4);
      mockFetch(
        {
          message:
            'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.',
        },
        { status: 403, headers: { 'x-ratelimit-remaining': '0' } },
      );

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).message).toContain('at least one minute');
        expect((err as CogniPipeError).context).toMatchObject({
          status: 403,
          minimumWaitSeconds: 60,
        });
      }

      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  // ---------------------------------------------------------------------------
  // Network failures, timeouts and unusable bodies — STEP_EXECUTION_FAILED
  // ---------------------------------------------------------------------------

  describe('transport errors', () => {
    it('throws STEP_EXECUTION_FAILED with a sanitized copy of the original error as cause on a network failure', async () => {
      expect.assertions(7);
      const networkError = Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' });
      global.fetch = jest.fn().mockRejectedValue(networkError);

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('ECONNREFUSED');
        const cause = (err as CogniPipeError).cause as (Error & { code?: string }) | undefined;
        expect(cause).toBeInstanceOf(Error);
        expect(cause).not.toBe(networkError);
        expect(cause?.code).toBe('ECONNREFUSED');
      }

      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it("keeps the error code from fetch's nested cause and drops the token at every level", async () => {
      expect.assertions(6);
      const inner = Object.assign(new Error(`getaddrinfo ENOTFOUND (auth: ${TEST_TOKEN})`), {
        code: 'ENOTFOUND',
      });
      global.fetch = jest.fn().mockRejectedValue(new TypeError('fetch failed', { cause: inner }));

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        const cause = (err as CogniPipeError).cause as (Error & { code?: string }) | undefined;
        expect(cause?.name).toBe('TypeError');
        expect(cause?.code).toBe('ENOTFOUND');
        expect(cause?.cause).toBeUndefined();
        expect(serializeError(err as CogniPipeError)).not.toContain(TEST_TOKEN);
      }

      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('stringifies a non-Error rejection from fetch', async () => {
      expect.assertions(4);
      global.fetch = jest.fn().mockRejectedValue('raw string failure');

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('raw string failure');
        expect((err as CogniPipeError).cause).toBeUndefined();
      }
    });

    it('throws STEP_EXECUTION_FAILED with a sanitized abort as cause when the request times out', async () => {
      expect.assertions(6);
      jest.useFakeTimers();
      global.fetch = jest.fn().mockImplementation((_url: string, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      });

      const pending = node.execute(listConfig, mockCtx);
      jest.advanceTimersByTime(30_000);

      try {
        await pending;
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('timed out after 30000ms');
        // A sanitized copy keeps the name without retaining the original object.
        expect((err as CogniPipeError).cause).toMatchObject({ name: 'AbortError' });
        expect((err as CogniPipeError).cause).not.toBeInstanceOf(DOMException);
      }

      expect(jest.getTimerCount()).toBe(0);
    });

    it('does not time out before 30 seconds have passed', async () => {
      expect.assertions(1);
      jest.useFakeTimers();
      let signal: AbortSignal | undefined;
      global.fetch = jest.fn().mockImplementation((_url: string, init?: RequestInit) => {
        signal = init?.signal ?? undefined;
        return new Promise(() => undefined);
      });

      void node.execute(listConfig, mockCtx);
      jest.advanceTimersByTime(29_999);

      expect(signal?.aborted).toBe(false);
    });

    it('times out a response body that never finishes, measured from the request start', async () => {
      expect.assertions(6);
      jest.useFakeTimers();
      let signal: AbortSignal | undefined;
      global.fetch = jest.fn().mockImplementation((_url: string, init?: RequestInit) => {
        signal = init?.signal ?? undefined;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          // Headers have arrived, but the body stays pending until the request is aborted.
          text: () =>
            new Promise((_resolve, reject) => {
              signal?.addEventListener('abort', () => {
                reject(new DOMException('The operation was aborted.', 'AbortError'));
              });
            }),
        } as unknown as Response);
      });

      const outcome = node.execute(listConfig, mockCtx).then(
        () => undefined,
        (err: unknown) => err,
      );
      await jest.advanceTimersByTimeAsync(29_999);
      expect(signal?.aborted).toBe(false);

      await jest.advanceTimersByTimeAsync(1);
      const err = await outcome;
      expect(signal?.aborted).toBe(true);
      expect(isCogniPipeError(err)).toBe(true);
      expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
      expect((err as CogniPipeError).message).toContain('timed out after 30000ms');
      expect(jest.getTimerCount()).toBe(0);
    });

    it('throws STEP_EXECUTION_FAILED when a success body is not JSON', async () => {
      expect.assertions(5);
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => '<html>Bad gateway</html>',
      } as unknown as Response);

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('JSON');
        expect(((err as CogniPipeError).cause as Error).name).toBe('SyntaxError');
        expect(serializeError(err as CogniPipeError)).not.toContain(TEST_TOKEN);
      }
    });

    it('never echoes parser text from an invalid-JSON response, in the message or the cause', async () => {
      expect.assertions(4);
      mockFetch({}, { status: 200 });
      const spy = jest.spyOn(JSON, 'parse').mockImplementation(() => {
        throw new SyntaxError(`Unexpected token ${TEST_TOKEN}`);
      });

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).message).toContain('could not be parsed as JSON.');
        expect((err as CogniPipeError).cause).toMatchObject({ name: 'SyntaxError' });
        expect(serializeError(err as CogniPipeError)).not.toContain(TEST_TOKEN);
      } finally {
        spy.mockRestore();
      }
    });

    it('reports a dropped connection while reading the body as a request failure, not invalid JSON', async () => {
      expect.assertions(5);
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => {
          throw new TypeError('terminated');
        },
      } as unknown as Response);

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('terminated');
        expect((err as CogniPipeError).message).not.toContain('JSON');
        expect(((err as CogniPipeError).cause as Error).name).toBe('TypeError');
      }
    });

    it('stringifies a non-Error thrown while reading the body', async () => {
      expect.assertions(5);
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => {
          throw 'raw body failure';
        },
      } as unknown as Response);

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('raw body failure');
        expect((err as CogniPipeError).message).not.toContain('parsed as JSON');
        expect((err as CogniPipeError).cause).toBeUndefined();
      }
    });

    it('stringifies a non-Error thrown while parsing the body', async () => {
      expect.assertions(4);
      mockFetch({}, { status: 200 });
      const spy = jest.spyOn(JSON, 'parse').mockImplementation(() => {
        throw 'raw parse failure';
      });

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('raw parse failure');
        expect((err as CogniPipeError).cause).toBeUndefined();
      } finally {
        spy.mockRestore();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Redirects — only same-origin https hops are followed
  // ---------------------------------------------------------------------------

  describe('redirects', () => {
    it('refuses a redirect to a non-https URL and does not follow it', async () => {
      expect.assertions(5);
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 307,
        headers: new Headers({
          location: 'http://api.github.com/repos/acme/widgets/issues/7/comments',
        }),
        text: async () => '',
      } as unknown as Response);

      try {
        await node.execute(commentConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('redirected');
        expect((err as CogniPipeError).message).toContain('307');
      }

      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('follows a same-origin https redirect, preserving the method and body', async () => {
      expect.assertions(5);
      const target = 'https://api.github.com/repositories/1/issues/7/comments';
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 307,
          headers: new Headers({ location: target }),
          text: async () => '',
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 201,
          headers: new Headers(),
          text: async () => JSON.stringify(rawComment),
        } as unknown as Response);

      const result = (await node.execute(commentConfig, mockCtx)) as GitHubCreateCommentOutput;

      expect(global.fetch).toHaveBeenCalledTimes(2);
      const [secondUrl, secondInit] = (global.fetch as jest.Mock).mock.calls[1] as [
        string,
        { method: string; body?: string },
      ];
      expect(secondUrl).toBe(target);
      expect(secondInit.method).toBe('POST');
      expect(JSON.parse(secondInit.body ?? '')).toEqual({ body: 'LGTM!' });
      expect(result.id).toBe(123456);
    });

    it('refuses a cross-origin https redirect', async () => {
      expect.assertions(4);
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 307,
        headers: new Headers({ location: 'https://evil.example.com/steal' }),
        text: async () => '',
      } as unknown as Response);

      try {
        await node.execute(commentConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('redirected');
      }

      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  // ---------------------------------------------------------------------------
  // Success bodies that are missing what this node relies on
  // ---------------------------------------------------------------------------

  describe('incomplete responses', () => {
    const { number: _n, ...issueWithoutNumber } = rawIssue;
    const { user: _u, ...issueWithoutUser } = rawIssue;
    const { changed_files: _c, ...prWithoutChangedFiles } = rawPullRequest;
    const { html_url: _h, ...commentWithoutUrl } = rawComment;

    it.each([
      ['an issue is an empty object', listConfig, [{}], 200],
      ['an issue has no number', listConfig, [issueWithoutNumber], 200],
      ['an issue number is negative', listConfig, [{ ...rawIssue, number: -1 }], 200],
      ['an issue has no user', listConfig, [issueWithoutUser], 200],
      ['an issue user has no login', listConfig, [{ ...rawIssue, user: {} }], 200],
      ['issue labels is not an array', listConfig, [{ ...rawIssue, labels: 'bug' }], 200],
      ['an issue label has no name', listConfig, [{ ...rawIssue, labels: [{}] }], 200],
      ['an issue body is a number', listConfig, [{ ...rawIssue, body: 123 }], 200],
      ['the issues list is not an array', listConfig, { message: 'surprise' }, 200],
      ['an issues item is not an object', listConfig, [42], 200],
      ['the pull request is an empty object', prConfig, {}, 200],
      ['the pull request number is zero', prConfig, { ...rawPullRequest, number: 0 }, 200],
      ['the pull request has no changed_files', prConfig, prWithoutChangedFiles, 200],
      ['the pull request base has no ref', prConfig, { ...rawPullRequest, base: {} }, 200],
      ['the pull request head is missing', prConfig, { ...rawPullRequest, head: undefined }, 200],
      [
        'the pull request draft is not a boolean',
        prConfig,
        { ...rawPullRequest, draft: 'no' },
        200,
      ],
      ['the pull request is not an object', prConfig, [rawPullRequest], 200],
      ['the comment id is not a number', commentConfig, { ...rawComment, id: 'nope' }, 201],
      ['the comment id is not an integer', commentConfig, { ...rawComment, id: 1.5 }, 201],
      ['the comment has no html_url', commentConfig, commentWithoutUrl, 201],
      ['the comment is null', commentConfig, null, 201],
    ])('throws STEP_EXECUTION_FAILED when %s', async (_label, config, body, status) => {
      expect.assertions(4);
      mockFetch(body, { status });

      try {
        await node.execute(config as NodeConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('incomplete');
      }

      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  // ---------------------------------------------------------------------------
  // Error-message hygiene: truncation and the token
  // ---------------------------------------------------------------------------

  describe('error messages', () => {
    it('truncates a 5000-character error body to 500 characters in the message', async () => {
      expect.assertions(5);
      mockFetch(null, { status: 500, text: 'x'.repeat(5_000) });

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
        expect((err as CogniPipeError).message).toContain('x'.repeat(500));
        expect((err as CogniPipeError).message).not.toContain('x'.repeat(501));
        expect((err as CogniPipeError).message).toContain('truncated');
      }
    });

    it("truncates an oversized message inside GitHub's JSON error body", async () => {
      expect.assertions(3);
      mockFetch({ message: 'y'.repeat(5_000) }, { status: 422 });

      try {
        await node.execute(commentConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).message).not.toContain('y'.repeat(501));
        expect((err as CogniPipeError).message.length).toBeLessThan(700);
      }
    });

    it('redacts the token if an intermediary echoes it back in an error body', async () => {
      expect.assertions(4);
      mockFetch(null, { status: 500, text: `proxy debug: Authorization: Bearer ${TEST_TOKEN}` });

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).message).toContain('[redacted]');
        expect(serializeError(err as CogniPipeError)).not.toContain(TEST_TOKEN);
        expect((err as CogniPipeError).message).toContain('500');
      }
    });

    it('redacts the token from the message AND the cause when a network error contains it', async () => {
      expect.assertions(5);
      global.fetch = jest.fn().mockRejectedValue(new Error(`connect failed (token=${TEST_TOKEN})`));

      try {
        await node.execute(listConfig, mockCtx);
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        expect((err as CogniPipeError).message).toContain('[redacted]');
        expect(((err as CogniPipeError).cause as Error).message).toContain('[redacted]');
        expect(serializeError(err as CogniPipeError)).not.toContain(TEST_TOKEN);
      }

      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    const failureScenarios: Array<[string, () => void]> = [
      ['401', () => mockFetch({ message: 'Bad credentials' }, { status: 401 })],
      ['404', () => mockFetch({ message: 'Not Found' }, { status: 404 })],
      [
        'a rate limit',
        () =>
          mockFetch(
            { message: 'API rate limit exceeded' },
            {
              status: 403,
              headers: {
                'x-ratelimit-remaining': '0',
                'x-ratelimit-reset': String(RESET_EPOCH_SECONDS),
              },
            },
          ),
      ],
      ['422', () => mockFetch({ message: 'Validation Failed' }, { status: 422 })],
      ['500', () => mockFetch({ message: 'Server Error' }, { status: 500 })],
      ['a 200 where 201 is required', () => mockFetch(rawComment, { status: 200 })],
      ['an incomplete body', () => mockFetch({}, { status: 201 })],
      [
        'a network failure',
        () => {
          global.fetch = jest.fn().mockRejectedValue(new Error('ECONNRESET'));
        },
      ],
    ];

    it.each(failureScenarios)(
      'never includes the token in the message, context or cause for %s',
      async (_label, arrange) => {
        expect.assertions(3);
        arrange();

        try {
          await node.execute(commentConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect(serializeError(err as CogniPipeError)).not.toContain(TEST_TOKEN);
        }
      },
    );
  });

  // ---------------------------------------------------------------------------
  // create-issue and close-issue
  // ---------------------------------------------------------------------------

  describe('create-issue and close-issue', () => {
    const createIssueConfig = {
      action: 'create-issue',
      repo: 'o/r',
      title: 'Broken build',
    } as NodeConfig;
    const closeIssueConfig = { action: 'close-issue', repo: 'o/r', issueNumber: 7 } as NodeConfig;

    const rawCreatedIssue = {
      number: 12,
      title: 'Broken build',
      state: 'open',
      html_url: 'https://github.com/o/r/issues/12',
      user: { login: 'octocat' },
    };
    const rawClosedByAction = {
      number: 7,
      title: 'Old bug',
      state: 'closed',
      html_url: 'https://github.com/o/r/issues/7',
    };

    describe('create-issue', () => {
      it('POSTs only the title when nothing optional is configured, and returns the issue on 201', async () => {
        mockFetch(rawCreatedIssue, { status: 201 });

        const result = await node.execute(createIssueConfig, mockCtx);

        const { url, init } = firstFetchCall();
        expect(url.origin + url.pathname).toBe('https://api.github.com/repos/o/r/issues');
        expect(init.method).toBe('POST');
        expect(init.headers).toEqual({
          Authorization: `Bearer ${TEST_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'cognipipe-node-github',
          'Content-Type': 'application/json',
        });
        expect(init.body).toBe('{"title":"Broken build"}');
        expect(result).toEqual({
          action: 'create-issue',
          number: 12,
          url: 'https://github.com/o/r/issues/12',
          title: 'Broken build',
          state: 'open',
        });
      });

      it('includes body, labels and assignees when configured', async () => {
        mockFetch(rawCreatedIssue, { status: 201 });

        await node.execute(
          {
            ...createIssueConfig,
            body: 'Steps to reproduce',
            labels: ['bug', 'help wanted'],
            assignees: ['octocat'],
          } as NodeConfig,
          mockCtx,
        );

        expect(JSON.parse(firstFetchCall().init.body ?? '')).toEqual({
          title: 'Broken build',
          body: 'Steps to reproduce',
          labels: ['bug', 'help wanted'],
          assignees: ['octocat'],
        });
      });

      it.each([
        ['body', { body: 'text' }],
        ['labels', { labels: ['bug'] }],
        ['assignees', { assignees: ['octocat'] }],
      ])('includes only %s when it is the only optional key configured', async (key, extra) => {
        mockFetch(rawCreatedIssue, { status: 201 });

        await node.execute({ ...createIssueConfig, ...extra } as NodeConfig, mockCtx);

        const sent = JSON.parse(firstFetchCall().init.body ?? '') as Record<string, unknown>;
        expect(Object.keys(sent).sort()).toEqual(['title', key].sort());
      });

      it('round-trips Unicode and emoji in title and body', async () => {
        mockFetch(rawCreatedIssue, { status: 201 });
        const title = 'Привет 世界 🚀 café';
        const body = 'Ünïcödé ✅ 日本語 👩‍💻';

        await node.execute({ ...createIssueConfig, title, body } as NodeConfig, mockCtx);

        expect(JSON.parse(firstFetchCall().init.body ?? '')).toEqual({ title, body });
      });

      it('honours a custom baseUrl and tokenEnv', async () => {
        process.env.GHE_TOKEN = 'ghe-secret';
        mockFetch(rawCreatedIssue, { status: 201 });

        await node.execute(
          {
            ...createIssueConfig,
            baseUrl: 'https://ghe.example.com/api/v3/',
            tokenEnv: 'GHE_TOKEN',
          } as NodeConfig,
          mockCtx,
        );

        const { url, init } = firstFetchCall();
        expect(url.origin + url.pathname).toBe('https://ghe.example.com/api/v3/repos/o/r/issues');
        expect(init.headers.Authorization).toBe('Bearer ghe-secret');
      });

      it('accepts a 256-character title, a 65536-character body and 10 assignees', async () => {
        mockFetch(rawCreatedIssue, { status: 201 });

        await node.execute(
          {
            ...createIssueConfig,
            title: 't'.repeat(256),
            body: 'b'.repeat(65_536),
            assignees: Array.from({ length: 10 }, (_, i) => `user${i}`),
          } as NodeConfig,
          mockCtx,
        );

        expect(global.fetch).toHaveBeenCalledTimes(1);
      });
    });

    describe('close-issue', () => {
      it('PATCHes state closed with state_reason completed by default and returns the issue on 200', async () => {
        mockFetch(rawClosedByAction, { status: 200 });

        const result = await node.execute(closeIssueConfig, mockCtx);

        const { url, init } = firstFetchCall();
        expect(url.origin + url.pathname).toBe('https://api.github.com/repos/o/r/issues/7');
        expect(init.method).toBe('PATCH');
        expect(init.headers['Content-Type']).toBe('application/json');
        expect(init.headers).toMatchObject({
          Authorization: `Bearer ${TEST_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'cognipipe-node-github',
        });
        expect(JSON.parse(init.body ?? '')).toEqual({
          state: 'closed',
          state_reason: 'completed',
        });
        expect(result).toEqual({
          action: 'close-issue',
          number: 7,
          url: 'https://github.com/o/r/issues/7',
          state: 'closed',
        });
      });

      it('sends state_reason not_planned when reason is not_planned', async () => {
        mockFetch(rawClosedByAction, { status: 200 });

        await node.execute({ ...closeIssueConfig, reason: 'not_planned' } as NodeConfig, mockCtx);

        expect(JSON.parse(firstFetchCall().init.body ?? '')).toEqual({
          state: 'closed',
          state_reason: 'not_planned',
        });
      });

      it('returns normally when the response carries a pull_request key (closing a PR by number)', async () => {
        mockFetch(
          {
            ...rawClosedByAction,
            html_url: 'https://github.com/o/r/pull/7',
            pull_request: { url: 'https://api.github.com/repos/o/r/pulls/7' },
          },
          { status: 200 },
        );

        const result = await node.execute(closeIssueConfig, mockCtx);

        expect(result).toEqual({
          action: 'close-issue',
          number: 7,
          url: 'https://github.com/o/r/pull/7',
          state: 'closed',
        });
      });
    });

    describe('config validation', () => {
      const invalid: [string, Record<string, unknown>, string][] = [
        ['an empty title', { title: '' }, 'title'],
        ['a 257-character title', { title: 't'.repeat(257) }, 'title'],
        ['a missing title', { title: undefined }, 'title'],
        ['a 65537-character body', { body: 'b'.repeat(65_537) }, 'body'],
        [
          '11 assignees',
          { assignees: Array.from({ length: 11 }, (_, i) => `user${i}`) },
          'assignees',
        ],
        ['an empty assignee string', { assignees: ['octocat', ''] }, 'assignees'],
        ['an empty label string', { labels: ['bug', ''] }, 'labels'],
      ];

      it.each(invalid)(
        'create-issue rejects %s with NODE_CONFIG_INVALID',
        async (_label, extra, field) => {
          expect.assertions(5);

          try {
            await node.execute({ ...createIssueConfig, ...extra } as NodeConfig, mockCtx);
          } catch (err) {
            expect(isCogniPipeError(err)).toBe(true);
            expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
            // The failing field must be the one under test, not some other field.
            expect((err as CogniPipeError).message).toContain(field);
            const path = String((err as CogniPipeError).context?.['path']);
            // The SDK formats array items as `labels[1]`, nested keys as `a.b`.
            expect(
              path === field || path.startsWith(`${field}[`) || path.startsWith(`${field}.`),
            ).toBe(true);
          }

          expect(global.fetch).not.toHaveBeenCalled();
        },
      );

      const invalidClose: [string, Record<string, unknown>, string][] = [
        ['issueNumber 0', { issueNumber: 0 }, 'issueNumber'],
        ['issueNumber 1.5', { issueNumber: 1.5 }, 'issueNumber'],
        ['a negative issueNumber', { issueNumber: -3 }, 'issueNumber'],
        ['a missing issueNumber', { issueNumber: undefined }, 'issueNumber'],
        ["reason 'duplicate'", { reason: 'duplicate' }, 'reason'],
      ];

      it.each(invalidClose)(
        'close-issue rejects %s with NODE_CONFIG_INVALID',
        async (_label, extra, field) => {
          expect.assertions(5);

          try {
            await node.execute({ ...closeIssueConfig, ...extra } as NodeConfig, mockCtx);
          } catch (err) {
            expect(isCogniPipeError(err)).toBe(true);
            expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
            // The failing field must be the one under test, not some other field.
            expect((err as CogniPipeError).message).toContain(field);
            const path = String((err as CogniPipeError).context?.['path']);
            // The SDK formats a nested key as `a.b` (close-issue has no array fields).
            expect(
              path === field || path.startsWith(`${field}[`) || path.startsWith(`${field}.`),
            ).toBe(true);
          }

          expect(global.fetch).not.toHaveBeenCalled();
        },
      );

      it('lists all five supported actions when action is unknown', async () => {
        expect.assertions(7);

        try {
          await node.execute({ ...listConfig, action: 'delete-repo' } as NodeConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
          for (const action of [
            'list-issues',
            'get-pr',
            'create-comment',
            'create-issue',
            'close-issue',
          ]) {
            expect((err as CogniPipeError).message).toContain(action);
          }
        }
      });
    });

    describe('HTTP and response errors', () => {
      const actions: [string, NodeConfig, number][] = [
        ['create-issue', createIssueConfig, 201],
        ['close-issue', closeIssueConfig, 200],
      ];

      it('create-issue fails when GitHub answers 200 instead of 201', async () => {
        expect.assertions(4);
        mockFetch(rawCreatedIssue, { status: 200 });

        try {
          await node.execute(createIssueConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain('HTTP 200 where HTTP 201 was expected');
        }
        expect(global.fetch).toHaveBeenCalledTimes(1);
      });

      it('close-issue fails when GitHub answers 201 instead of 200', async () => {
        expect.assertions(4);
        mockFetch(rawClosedByAction, { status: 201 });

        try {
          await node.execute(closeIssueConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain('HTTP 201 where HTTP 200 was expected');
        }
        expect(global.fetch).toHaveBeenCalledTimes(1);
      });

      it.each(actions)('%s: 404 names the repository', async (_name, config) => {
        expect.assertions(5);
        mockFetch({ message: 'Not Found' }, { status: 404 });

        try {
          await node.execute(config, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain('404');
          expect((err as CogniPipeError).message).toContain('"o/r"');
          expect((err as CogniPipeError).message).not.toContain(TEST_TOKEN);
        }
      });

      it.each(actions)(
        '%s: 410 says issues are disabled for the repository',
        async (_name, config) => {
          expect.assertions(5);
          mockFetch({ message: 'Issues are disabled for this repo' }, { status: 410 });

          try {
            await node.execute(config, mockCtx);
          } catch (err) {
            expect(isCogniPipeError(err)).toBe(true);
            expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
            expect((err as CogniPipeError).message).toContain('410');
            expect((err as CogniPipeError).message).toContain(
              'issues are disabled for this repository',
            );
            expect((err as CogniPipeError).message).toContain('o/r');
          }
        },
      );

      it.each(actions)("%s: 410 includes GitHub's own message", async (_name, config) => {
        expect.assertions(5);
        mockFetch({ message: 'Issue was deleted upstream' }, { status: 410 });

        try {
          await node.execute(config, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain(
            'issues are disabled for this repository',
          );
          expect((err as CogniPipeError).message).toContain('was deleted');
          expect((err as CogniPipeError).message).toContain('Issue was deleted upstream');
        }
      });

      it.each(actions)('%s: 410 redacts a token echoed in the body', async (_name, config) => {
        expect.assertions(5);
        mockFetch(
          { message: `Gone for ${TEST_TOKEN}` },
          { status: 410, text: `{"message":"Gone for ${TEST_TOKEN}"}` },
        );

        try {
          await node.execute(config, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain('[redacted]');
          expect((err as CogniPipeError).message).not.toContain(TEST_TOKEN);
          expect(serializeError(err as CogniPipeError)).not.toContain(TEST_TOKEN);
        }
      });

      it.each(actions)("%s: 422 includes GitHub's message", async (_name, config) => {
        expect.assertions(4);
        mockFetch({ message: 'Validation Failed' }, { status: 422 });

        try {
          await node.execute(config, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain('422');
          expect((err as CogniPipeError).message).toContain('Validation Failed');
        }
      });

      it.each(actions)(
        '%s: 401 names the token variable but not the token',
        async (_name, config) => {
          expect.assertions(5);
          mockFetch({ message: 'Bad credentials' }, { status: 401 });

          try {
            await node.execute(config, mockCtx);
          } catch (err) {
            expect(isCogniPipeError(err)).toBe(true);
            expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
            expect((err as CogniPipeError).message).toContain('401');
            expect((err as CogniPipeError).message).toContain('GITHUB_TOKEN');
            expect((err as CogniPipeError).message).not.toContain(TEST_TOKEN);
          }
        },
      );

      it.each(actions)('%s: 403 rate limit reports the reset time', async (_name, config) => {
        expect.assertions(4);
        mockFetch(
          { message: 'API rate limit exceeded' },
          {
            status: 403,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(RESET_EPOCH_SECONDS),
            },
          },
        );

        try {
          await node.execute(config, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain('rate limit');
          expect((err as CogniPipeError).message).toContain(RESET_ISO);
        }
      });

      const { number: _n, ...withoutNumber } = rawCreatedIssue;
      const { html_url: _h, ...withoutUrl } = rawCreatedIssue;
      const { title: _t, ...withoutTitle } = rawCreatedIssue;
      const { state: _s, ...withoutState } = rawCreatedIssue;

      it.each([
        ['number is missing', withoutNumber],
        ['number is not a positive integer', { ...rawCreatedIssue, number: 0 }],
        ['html_url is missing', withoutUrl],
        ['html_url is not a string', { ...rawCreatedIssue, html_url: 42 }],
        ['title is missing', withoutTitle],
        ['title is not a string', { ...rawCreatedIssue, title: 5 }],
        ['state is missing', withoutState],
        ['the response is not an object', [rawCreatedIssue]],
      ])('create-issue fails with an incomplete-response error when %s', async (_label, body) => {
        expect.assertions(4);
        mockFetch(body, { status: 201 });

        try {
          await node.execute(createIssueConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain('incomplete response');
          expect((err as CogniPipeError).message).not.toContain(TEST_TOKEN);
        }
      });

      const { number: _cn, ...closedWithoutNumber } = rawClosedByAction;
      const { html_url: _ch, ...closedWithoutUrl } = rawClosedByAction;
      const { state: _cs, ...closedWithoutState } = rawClosedByAction;

      it.each([
        ['number is missing', closedWithoutNumber],
        ['number is not a positive integer', { ...rawClosedByAction, number: 1.5 }],
        ['html_url is missing', closedWithoutUrl],
        ['state is missing', closedWithoutState],
        ['state is not a string', { ...rawClosedByAction, state: false }],
        ['the response is null', null],
      ])('close-issue fails with an incomplete-response error when %s', async (_label, body) => {
        expect.assertions(4);
        mockFetch(body, { status: 200 });

        try {
          await node.execute(closeIssueConfig, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect((err as CogniPipeError).message).toContain('incomplete response');
          expect((err as CogniPipeError).message).not.toContain(TEST_TOKEN);
        }
      });

      it.each([
        ['html_url', { ...rawCreatedIssue, html_url: '' }],
        ['state', { ...rawCreatedIssue, state: '' }],
      ])(
        'create-issue fails with an incomplete-response error when %s is empty',
        async (_f, body) => {
          expect.assertions(4);
          mockFetch(body, { status: 201 });

          try {
            await node.execute(createIssueConfig, mockCtx);
          } catch (err) {
            expect(isCogniPipeError(err)).toBe(true);
            expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
            expect((err as CogniPipeError).message).toContain('incomplete response');
            expect((err as CogniPipeError).message).not.toContain(TEST_TOKEN);
          }
        },
      );

      it.each([
        ['html_url', { ...rawClosedByAction, html_url: '' }],
        ['state', { ...rawClosedByAction, state: '' }],
      ])(
        'close-issue fails with an incomplete-response error when %s is empty',
        async (_f, body) => {
          expect.assertions(4);
          mockFetch(body, { status: 200 });

          try {
            await node.execute(closeIssueConfig, mockCtx);
          } catch (err) {
            expect(isCogniPipeError(err)).toBe(true);
            expect((err as CogniPipeError).code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
            expect((err as CogniPipeError).message).toContain('incomplete response');
            expect((err as CogniPipeError).message).not.toContain(TEST_TOKEN);
          }
        },
      );

      it.each(actions)('%s: never leaks the token when a body echoes it', async (_name, config) => {
        expect.assertions(3);
        mockFetch(
          { message: `bad request for ${TEST_TOKEN}` },
          { status: 422, text: `{"message":"bad request for ${TEST_TOKEN}"}` },
        );

        try {
          await node.execute(config, mockCtx);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          expect((err as CogniPipeError).message).toContain('[redacted]');
          expect(serializeError(err as CogniPipeError)).not.toContain(TEST_TOKEN);
        }
      });
    });
  });
});
