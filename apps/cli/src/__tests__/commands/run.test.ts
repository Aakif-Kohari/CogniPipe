import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mockParseFile = jest.fn();
const mockValidate = jest.fn();
const mockRegister = jest.fn();
const mockRun = jest.fn();

jest.unstable_mockModule('@cognipipe/core', () => {
  const actual = jest.requireActual<typeof import('@cognipipe/core')>('@cognipipe/core');
  return {
    ...actual,
    WorkflowParser: jest.fn().mockImplementation(() => ({ parseFile: mockParseFile })),
    WorkflowValidator: jest.fn().mockImplementation(() => ({ validate: mockValidate })),
    NodeRegistry: jest.fn().mockImplementation(() => ({
      register: mockRegister,
      has: jest.fn().mockReturnValue(true),
    })),
    WorkflowExecutor: jest.fn().mockImplementation(() => ({ run: mockRun })),
  };
});

jest.unstable_mockModule(
  '@cognipipe/node-fake-single-match',
  () => ({
    MatchingNode: class {
      static cogniNodeMeta = { type: '@cognipipe/node-fake-single-match' };
    },
  }),
  { virtual: true },
);

jest.unstable_mockModule(
  '@cognipipe/node-fake-ambiguous',
  () => ({
    NodeA: class {
      static cogniNodeMeta = { type: '@cognipipe/node-fake-ambiguous' };
    },
    NodeB: class {
      static cogniNodeMeta = { type: '@cognipipe/node-fake-ambiguous' };
    },
  }),
  { virtual: true },
);

jest.unstable_mockModule(
  '@cognipipe/node-fake-broken',
  () => {
    throw new Error(`boom while loading ${'x'.repeat(2000)}`);
  },
  { virtual: true },
);

jest.unstable_mockModule(
  '@cognipipe/node-fake-throws-string',
  () => {
    throw 'not an error object';
  },
  { virtual: true },
);

// Both the mocked package's real exports (CogniPipeError, error codes) and the
// module under test must be loaded via dynamic import, AFTER the mock is
// registered above — a static `import` here would race the mock, exactly like
// the bug this replaces.
const { CogniPipeError, COGNIPIPE_ERROR_CODES } = await import('@cognipipe/core');
const { createRunCommand } = await import('../../commands/run.js');

function makeConfig(
  steps: Array<{ name: string; uses: string }> = [{ name: 'step-1', uses: 'commander' }],
) {
  return { name: 'daily-report', version: '1.0.0', steps };
}

function makeExecutionResult(
  overrides: Partial<{
    steps: Record<string, unknown>;
    stepErrors: unknown[];
    outputs: Record<string, unknown>;
  }> = {},
) {
  const steps = overrides.steps ?? {};
  return {
    context: { toJSON: () => ({ steps }) },
    stepErrors: overrides.stepErrors ?? [],
    outputs: overrides.outputs ?? {},
  };
}

let logSpy: ReturnType<typeof jest.spyOn>;
let errorSpy: ReturnType<typeof jest.spyOn>;

async function run(args: string[]): Promise<number | undefined> {
  process.exitCode = undefined;
  const command = createRunCommand();
  await command.parseAsync(args, { from: 'user' });
  const exitCode = process.exitCode;
  process.exitCode = undefined;
  return exitCode;
}

beforeEach(() => {
  jest.clearAllMocks();
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  logSpy.mockRestore();
  errorSpy.mockRestore();
});

describe('cognipipe run', () => {
  it('completes with exit code 0 for a valid workflow', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockResolvedValue(makeExecutionResult());

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(0);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('completed'));
  });

  it('prints step outputs when --verbose is passed', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockResolvedValue(
      makeExecutionResult({ steps: { 'step-1': { output: { ok: true }, durationMs: 12 } } }),
    );

    const exitCode = await run(['workflow.yaml', '--verbose']);

    expect(exitCode).toBe(0);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('✅ step-1:'), expect.any(String));
  });

  it('prints a warning and still exits 0 for continueOnError step failures', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockResolvedValue(
      makeExecutionResult({
        stepErrors: [{ stepName: 'step-2', error: new Error('boom') }],
      }),
    );

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(0);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Step "step-2" failed'));
  });

  it('warns that a continueOnError step may already have taken effect', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockResolvedValue(
      makeExecutionResult({
        stepErrors: [{ stepName: 'step-2', error: new Error('boom'), outcomeUnknown: true }],
      }),
    );

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(0);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('may already have taken effect'));
  });

  it('warns for a continueOnError error that carries the flag itself', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockResolvedValue(
      makeExecutionResult({
        stepErrors: [
          {
            stepName: 'step-2',
            error: new CogniPipeError('timed out', {
              code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
              context: { outcomeUnknown: true },
            }),
          },
        ],
      }),
    );

    await run(['workflow.yaml']);

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('may already have taken effect'));
  });

  it('does not warn about an unknown outcome for an ordinary continueOnError failure', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockResolvedValue(
      makeExecutionResult({ stepErrors: [{ stepName: 'step-2', error: new Error('boom') }] }),
    );

    await run(['workflow.yaml']);

    expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining('may already have taken'));
  });

  it('warns when a fatally failed step may already have taken effect', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockRejectedValue(
      new CogniPipeError('Step "step-1" failed: connection reset', {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: { stepName: 'step-1', outcomeUnknown: true },
      }),
    );

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('may already have taken effect'));
  });

  it('warns with step names when a fatally failed step has outcomeUnknownSteps', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockRejectedValue(
      new CogniPipeError('Step "step-1" failed: connection reset', {
        code: COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED,
        context: { outcomeUnknown: true, outcomeUnknownSteps: ['step-1', 'step-2'] },
      }),
    );

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('A failed step (step-1, step-2) may already have taken effect'),
    );
  });

  it('exits 1 with a WORKFLOW_PARSE_ERROR when the workflow file is not found', async () => {
    mockParseFile.mockRejectedValue(
      new CogniPipeError('Failed to read workflow file', {
        code: COGNIPIPE_ERROR_CODES.WORKFLOW_PARSE_ERROR,
      }),
    );

    const exitCode = await run(['does-not-exist.yaml']);

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('WORKFLOW_PARSE_ERROR'));
  });

  it('exits 1 with a WORKFLOW_VALIDATION_ERROR for invalid workflow structure', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockImplementation(() => {
      throw new CogniPipeError('Invalid workflow structure', {
        code: COGNIPIPE_ERROR_CODES.WORKFLOW_VALIDATION_ERROR,
      });
    });

    const exitCode = await run(['invalid.yaml']);

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('WORKFLOW_VALIDATION_ERROR'));
  });

  it('exits 1 with NODE_NOT_REGISTERED when a node package is not installed', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(
      makeConfig([{ name: 'step-1', uses: '@cognipipe/node-totally-fake-xyz' }]),
    );
    mockRun.mockRejectedValue(
      new CogniPipeError('Node "@cognipipe/node-totally-fake-xyz" is not registered', {
        code: COGNIPIPE_ERROR_CODES.NODE_NOT_REGISTERED,
      }),
    );

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('NODE_NOT_REGISTERED'));
  });

  it('exits 1 with a generic message for an unexpected non-CogniPipeError', async () => {
    mockParseFile.mockRejectedValue(new Error('disk on fire'));

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Unexpected error'),
      'disk on fire',
    );
  });

  it('exits 1 and stringifies a non-Error thrown value', async () => {
    mockParseFile.mockRejectedValue('raw string failure');

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Unexpected error'),
      'raw string failure',
    );
  });

  it('registers a node exported with a matching cogniNodeMeta.type and skips uninstalled packages', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(
      makeConfig([
        { name: 'a', uses: 'commander' },
        { name: 'b', uses: '@cognipipe/node-does-not-exist' },
      ]),
    );
    mockRun.mockResolvedValue(makeExecutionResult());

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(0);
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('registers a node whose export has a single matching cogniNodeMeta.type', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(
      makeConfig([{ name: 'a', uses: '@cognipipe/node-fake-single-match' }]),
    );
    mockRun.mockResolvedValue(makeExecutionResult());

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(0);
    expect(mockRegister).toHaveBeenCalledWith(
      '@cognipipe/node-fake-single-match',
      expect.any(Function),
    );
  });

  it('skips registration when a package exports two classes with the same cogniNodeMeta.type', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(
      makeConfig([{ name: 'a', uses: '@cognipipe/node-fake-ambiguous' }]),
    );
    mockRun.mockResolvedValue(makeExecutionResult());

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(0);
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('prints error context details when a thrown CogniPipeError includes a context object', async () => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockRejectedValue(
      new CogniPipeError('Node not registered', {
        code: COGNIPIPE_ERROR_CODES.NODE_NOT_REGISTERED,
        context: { stepName: 'step-1', uses: 'commander' },
      }),
    );

    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith('   Details:', expect.stringContaining('step-1'));
  });
});

describe('cognipipe run outputs', () => {
  const outputs = { summary: 'hello', count: 3 };
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cognipipe-run-'));
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockResolvedValue(makeExecutionResult({ outputs }));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('prints the outputs after the completed line', async () => {
    const exitCode = await run(['workflow.yaml']);

    expect(exitCode).toBe(0);
    const lines = logSpy.mock.calls.map(call => String(call[0]));
    const completed = lines.findIndex(line => line.includes('completed'));
    expect(lines.slice(completed + 1)).toEqual(['Outputs:', JSON.stringify(outputs, null, 2)]);
  });

  it('prints no Outputs section when there are none', async () => {
    mockRun.mockResolvedValue(makeExecutionResult());

    await run(['workflow.yaml']);

    expect(logSpy).not.toHaveBeenCalledWith('Outputs:');
  });

  it('writes pretty JSON to --output-file, creating directories and overwriting', async () => {
    const file = join(dir, 'nested', 'deep', 'out.json');

    await run(['workflow.yaml', '--output-file', file]);
    await writeFile(file, 'stale content that is longer than the real outputs, to be replaced');
    const exitCode = await run(['workflow.yaml', '--output-file', file]);

    expect(exitCode).toBe(0);
    await expect(readFile(file, 'utf8')).resolves.toBe(`${JSON.stringify(outputs, null, 2)}\n`);
  });

  it('exits 1 and names the path when --output-file cannot be written', async () => {
    const blocker = join(dir, 'not-a-directory');
    await writeFile(blocker, '');
    const file = join(blocker, 'out.json');

    const exitCode = await run(['workflow.yaml', '--output-file', file]);

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(file));
  });
});

// POSIX permission bits, symlinks and /dev/null are not available in the same form on Windows.
const itPosix = process.platform === 'win32' ? it.skip : it;

describe('cognipipe run outputs that JSON cannot hold', () => {
  const circular: Record<string, unknown> = {};
  circular['self'] = circular;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cognipipe-json-'));
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['a BigInt', 42n],
    ['a circular object', circular],
    ['Infinity', Infinity],
    ['an invalid Date', new Date('nope')],
    ['a Map', new Map([['a', 1]])],
    ['a Set', new Set([1])],
    ['a RegExp', /a/],
    ['an Error', new Error('details')],
    ['a boxed number', new Number(Infinity)],
    ['a class instance', new (class Result {})()],
    ['a custom null-rooted prototype', Object.create(Object.create(null) as object) as object],
    [
      'a prototype posing as Object.prototype',
      Object.create(
        Object.assign(Object.create(null) as object, { isPrototypeOf: true, constructor: Object }),
      ) as object,
    ],
    ['a function', () => 1],
    ['a symbol', Symbol('s')],
    ['an array hole', [undefined]],
  ])('prints %s, and fails only when a file was requested', async (_label, value) => {
    mockRun.mockResolvedValue(makeExecutionResult({ outputs: { value } }));
    const file = join(dir, 'out.json');
    await writeFile(file, 'previous');

    await expect(run(['workflow.yaml'])).resolves.toBe(0);
    await expect(run(['workflow.yaml', '--output-file', file])).resolves.toBe(1);
    await expect(readFile(file, 'utf8')).resolves.toBe('previous');
  });

  it('accepts an object with no prototype', async () => {
    const value = Object.assign(Object.create(null) as object, { a: 1 });
    mockRun.mockResolvedValue(makeExecutionResult({ outputs: { v: value } }));
    const file = join(dir, 'out.json');

    await expect(run(['workflow.yaml', '--output-file', file])).resolves.toBe(0);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ v: { a: 1 } });
  });

  it('omits an undefined property, as JSON does', async () => {
    mockRun.mockResolvedValue(makeExecutionResult({ outputs: { v: { a: 1, b: undefined } } }));
    const file = join(dir, 'out.json');

    await expect(run(['workflow.yaml', '--output-file', file])).resolves.toBe(0);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ v: { a: 1 } });
  });

  itPosix('writes an owner-only file through a symlink and leaves no temporary file', async () => {
    mockRun.mockResolvedValue(makeExecutionResult({ outputs: { a: 1 } }));
    const target = join(dir, 'target.json');
    const link = join(dir, 'link.json');
    await writeFile(target, 'old', { mode: 0o644 });
    await symlink(target, link);

    await expect(run(['workflow.yaml', '--output-file', link])).resolves.toBe(0);

    expect(JSON.parse(await readFile(target, 'utf8'))).toEqual({ a: 1 });
    expect((await stat(target)).mode & 0o777).toBe(0o600);
    await expect(readdir(dir)).resolves.toEqual(['link.json', 'target.json']);
  });

  itPosix('writes directly to a target that is not a regular file', async () => {
    mockRun.mockResolvedValue(makeExecutionResult({ outputs: { a: 1 } }));

    await expect(run(['workflow.yaml', '--output-file', '/dev/null'])).resolves.toBe(0);
    expect((await stat('/dev/null')).isCharacterDevice()).toBe(true);
  });

  it('exits 1 when the target is a directory', async () => {
    mockRun.mockResolvedValue(makeExecutionResult({ outputs: { a: 1 } }));

    await expect(run(['workflow.yaml', '--output-file', dir])).resolves.toBe(1);
  });
});

describe('cognipipe run output file cleanup', () => {
  it('removes the temporary file when the rename fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cognipipe-rename-'));
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockResolvedValue(makeExecutionResult({ outputs: { a: 1 } }));

    // A name over the filesystem limit: the temporary file is written, then rename() fails.
    await expect(run(['workflow.yaml', '--output-file', join(dir, 'x'.repeat(300))])).resolves.toBe(
      1,
    );
    await expect(readdir(dir)).resolves.toEqual([]);

    await rm(dir, { recursive: true, force: true });
  });
});

describe('cognipipe run output file links', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cognipipe-link-'));
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig());
    mockRun.mockResolvedValue(makeExecutionResult({ outputs: { a: 1 } }));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  itPosix('creates the missing target of a chain of symlinks and keeps the links', async () => {
    await symlink('middle.json', join(dir, 'link.json'));
    await symlink('target.json', join(dir, 'middle.json'));

    await expect(run(['workflow.yaml', '--output-file', join(dir, 'link.json')])).resolves.toBe(0);

    expect((await lstat(join(dir, 'link.json'))).isSymbolicLink()).toBe(true);
    expect((await lstat(join(dir, 'middle.json'))).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(join(dir, 'target.json'), 'utf8'))).toEqual({ a: 1 });
  });

  itPosix('creates the missing directories that a link points into', async () => {
    await symlink('missing/deep/result.json', join(dir, 'link.json'));

    await expect(run(['workflow.yaml', '--output-file', join(dir, 'link.json')])).resolves.toBe(0);

    const written = await readFile(join(dir, 'missing', 'deep', 'result.json'), 'utf8');
    expect(JSON.parse(written)).toEqual({ a: 1 });
    expect((await lstat(join(dir, 'link.json'))).isSymbolicLink()).toBe(true);
  });

  itPosix('resolves ".." after a directory link the way the filesystem does', async () => {
    await mkdir(join(dir, 'real', 'inner'), { recursive: true });
    await mkdir(join(dir, 'base'));
    await symlink('../real/inner', join(dir, 'base', 'sub'));
    await symlink('sub/../x.json', join(dir, 'base', 'out.json'));

    await expect(
      run(['workflow.yaml', '--output-file', join(dir, 'base', 'out.json')]),
    ).resolves.toBe(0);

    expect(JSON.parse(await readFile(join(dir, 'real', 'x.json'), 'utf8'))).toEqual({ a: 1 });
    await expect(readdir(join(dir, 'base'))).resolves.toEqual(['out.json', 'sub']);
  });

  async function makeChain(links: number): Promise<string> {
    let next = 'end.json';
    for (let i = 1; i <= links; i += 1) {
      await symlink(next, join(dir, `l${i}`));
      next = `l${i}`;
    }
    return join(dir, next);
  }

  itPosix('writes through a chain of 40 dangling links and keeps every link', async () => {
    const head = await makeChain(40);

    await expect(run(['workflow.yaml', '--output-file', head])).resolves.toBe(0);

    expect(JSON.parse(await readFile(join(dir, 'end.json'), 'utf8'))).toEqual({ a: 1 });
    for (let i = 1; i <= 40; i += 1) {
      expect((await lstat(join(dir, `l${i}`))).isSymbolicLink()).toBe(true);
    }
  });

  itPosix('refuses a chain of 41 dangling links without creating its target', async () => {
    const head = await makeChain(41);

    await expect(run(['workflow.yaml', '--output-file', head])).resolves.toBe(1);

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(head));
    await expect(readdir(dir)).resolves.not.toContain('end.json');
  });

  itPosix('does not collapse ".." typed after a directory link', async () => {
    await mkdir(join(dir, 'real', 'inner'), { recursive: true });
    await symlink(join(dir, 'real', 'inner'), join(dir, 'sub'));

    await expect(run(['workflow.yaml', '--output-file', `${dir}/sub/../x.json`])).resolves.toBe(0);

    expect(JSON.parse(await readFile(join(dir, 'real', 'x.json'), 'utf8'))).toEqual({ a: 1 });
    await expect(readdir(dir)).resolves.toEqual(['real', 'sub']);
  });

  it('resolves a relative path from the working directory', async () => {
    const name = `cognipipe-relative-${process.pid}.json`;

    await expect(run(['workflow.yaml', '--output-file', name])).resolves.toBe(0);

    expect(JSON.parse(await readFile(join(process.cwd(), name), 'utf8'))).toEqual({ a: 1 });
    await rm(join(process.cwd(), name));
  });

  itPosix('exits 1 on a symlink loop', async () => {
    await symlink('b.json', join(dir, 'a.json'));
    await symlink('a.json', join(dir, 'b.json'));

    await expect(run(['workflow.yaml', '--output-file', join(dir, 'a.json')])).resolves.toBe(1);
  });
});

describe('cognipipe run import failures', () => {
  it.each([
    ['@cognipipe/node-fake-broken', 'boom while loading'],
    ['@cognipipe/node-fake-throws-string', 'not an Error'],
  ])('prints why %s could not be imported', async (uses, reason) => {
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(makeConfig([{ name: 'step-1', uses }]));
    mockRun.mockResolvedValue(makeExecutionResult());

    await run(['workflow.yaml']);

    const logged = errorSpy.mock.calls.flat().join('\n');
    expect(logged).toContain(`Could not import "${uses}"`);
    expect(logged).toContain(reason);
    // The reason comes from outside the CLI, so it is bounded.
    expect(logged.length).toBeLessThan(700);
    expect(mockRegister).not.toHaveBeenCalled();
  });
});

describe('cognipipe run inputs', () => {
  const config = {
    ...makeConfig(),
    inputs: { n: { type: 'number' }, b: { type: 'boolean' }, q: { type: 'string' } },
  };
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cognipipe-inputs-'));
    mockParseFile.mockResolvedValue({});
    mockValidate.mockReturnValue(config);
    mockRun.mockResolvedValue(makeExecutionResult());
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('passes typed --input values to run(), splitting on the first =', async () => {
    const exitCode = await run([
      'workflow.yaml',
      '--input',
      'n=1',
      '--input',
      'b=true',
      '--input',
      'q=a=b',
    ]);

    expect(exitCode).toBe(0);
    expect(mockRun).toHaveBeenCalledWith(config, { inputs: { n: 1, b: true, q: 'a=b' } });
  });

  it('reads --input-file and lets --input override it', async () => {
    const file = join(dir, 'inputs.json');
    await writeFile(file, JSON.stringify({ n: 9, q: 'file' }));

    await run(['workflow.yaml', '--input-file', file, '--input', 'n=3']);

    expect(mockRun).toHaveBeenCalledWith(config, { inputs: { n: 3, q: 'file' } });
  });

  it('passes an empty object when nothing is provided, so the engine applies defaults', async () => {
    await run(['workflow.yaml']);

    expect(mockRun).toHaveBeenCalledWith(config, { inputs: {} });
  });

  it('calls run(config) alone for a workflow without inputs', async () => {
    const plain = makeConfig();
    mockValidate.mockReturnValue(plain);

    await run(['workflow.yaml']);

    expect(mockRun.mock.calls).toEqual([[plain]]);
  });

  it.each(['typo=1', 'noequals', 'n=abc', 'b=yes'])(
    'exits 1 without running for --input %s',
    async flag => {
      const exitCode = await run(['workflow.yaml', '--input', flag]);

      expect(exitCode).toBe(1);
      expect(mockRun).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('[WORKFLOW_INPUT_INVALID]'));
    },
  );

  it.each([
    ['[1]', 'must contain a JSON object'],
    ['null', 'must contain a JSON object'],
    ['42', 'must contain a JSON object'],
    ['{oops', 'is not valid JSON'],
  ])('exits 1 without running when the input file holds %s', async (contents, message) => {
    const file = join(dir, 'bad.json');
    await writeFile(file, contents);

    const exitCode = await run(['workflow.yaml', '--input-file', file]);

    expect(exitCode).toBe(1);
    expect(mockRun).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(message));
  });

  it('exits 1 without running when the input file is missing', async () => {
    const exitCode = await run(['workflow.yaml', '--input-file', join(dir, 'missing.json')]);

    expect(exitCode).toBe(1);
    expect(mockRun).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('could not be read'));
  });
});
