/**
 * @module run.output-faults.test
 *
 * Covers `--output-file` failures that a real filesystem cannot produce on demand, by
 * overriding single `node:fs/promises` calls and passing everything else through.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as nodeFs from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mockRename = jest.fn(fs.rename);
const mockRm = jest.fn(fs.rm);
const mockStat = jest.fn(fs.stat);
const mockFstatSync = jest.fn(nodeFs.fstatSync);

jest.unstable_mockModule('node:fs', () => ({ ...nodeFs, fstatSync: mockFstatSync }));

jest.unstable_mockModule('node:fs/promises', () => ({
  ...fs,
  rename: mockRename,
  rm: mockRm,
  stat: mockStat,
}));

jest.unstable_mockModule('@cognipipe/core', () => {
  const actual = jest.requireActual<typeof import('@cognipipe/core')>('@cognipipe/core');
  return {
    ...actual,
    WorkflowParser: jest.fn(() => ({ parseFile: async () => ({}) })),
    WorkflowValidator: jest.fn(() => ({
      validate: () => ({ name: 'faults', version: '1.0.0', steps: [] }),
    })),
    NodeRegistry: jest.fn(),
    WorkflowExecutor: jest.fn(() => ({
      run: async () => ({
        context: { toJSON: () => ({ steps: {} }) },
        stepErrors: [],
        outputs: { a: 1 },
      }),
    })),
  };
});

const { createRunCommand } = await import('../../commands/run.js');

describe('cognipipe run --output-file faults', () => {
  let dir: string;
  let file: string;
  let errorSpy: jest.SpiedFunction<typeof console.error>;

  async function run(): Promise<typeof process.exitCode> {
    await createRunCommand().parseAsync(['workflow.yaml', '--output-file', file], { from: 'user' });
    return process.exitCode;
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'cognipipe-faults-'));
    file = join(dir, 'out.json');
    await fs.writeFile(file, 'previous');
    jest.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    process.exitCode = 0;
    jest.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('reports the write error, not a cleanup error that follows it', async () => {
    mockRename.mockRejectedValueOnce(new Error('rename failed'));
    mockRm.mockRejectedValueOnce(new Error('cleanup failed'));

    await expect(run()).resolves.toBe(1);

    const logged = errorSpy.mock.calls.flat().join('\n');
    expect(logged).toContain('rename failed');
    expect(logged).not.toContain('cleanup failed');
    await expect(fs.readFile(file, 'utf8')).resolves.toBe('previous');
  });

  it('refuses to write if a stream target turns out to be a regular file', async () => {
    // The first check sees a device; by the time the file is opened it is a regular file.
    mockStat.mockResolvedValueOnce({ isFile: () => false } as Awaited<ReturnType<typeof fs.stat>>);

    await expect(run()).resolves.toBe(1);

    expect(errorSpy.mock.calls.flat().join('\n')).toContain('target changed');
    await expect(fs.readFile(file, 'utf8')).resolves.toBe('previous');
  });

  it.each([
    ['stdout', 1, process.stdout],
    ['stderr', 2, process.stderr],
  ])('appends to %s when the path is the file behind it', async (_name, fd, stream) => {
    const behind = nodeFs.statSync(file);
    mockFstatSync.mockImplementation(((asked: number) =>
      asked === fd ? behind : nodeFs.fstatSync(asked)) as typeof nodeFs.fstatSync);
    const written = jest.spyOn(stream, 'write').mockImplementation(((
      _chunk: unknown,
      done: (err?: Error) => void,
    ) => {
      done();
      return true;
    }) as typeof stream.write);

    await expect(run()).resolves.toBe(0);

    expect(written).toHaveBeenCalledWith('{\n  "a": 1\n}\n', expect.any(Function));
    await expect(fs.readFile(file, 'utf8')).resolves.toBe('previous');
    mockFstatSync.mockImplementation(nodeFs.fstatSync);
  });

  it('exits 1, without crashing, when the stream also emits an error event', async () => {
    const behind = nodeFs.statSync(file);
    mockFstatSync.mockReturnValueOnce(behind);
    const listeners = process.stdout.listenerCount('error');
    // As Node does for a closed pipe: the callback first, then the event.
    jest.spyOn(process.stdout, 'write').mockImplementation(((
      _chunk: unknown,
      done: (err?: Error) => void,
    ) => {
      const failure = new Error('write EPIPE');
      done(failure);
      process.stdout.emit('error', failure);
      return false;
    }) as typeof process.stdout.write);

    await expect(run()).resolves.toBe(1);

    const logged = errorSpy.mock.calls.flat().join('\n');
    expect(logged).toContain('write EPIPE');
    expect(logged).toContain('already ran');
    expect(process.stdout.listenerCount('error')).toBe(listeners);
  });
});
