import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Command } from 'commander';
import { createCompletionCommand } from '../../commands/completion.ts';
import { program } from '../../index.ts';

async function run(args: string[], getProgram: () => Command = () => program) {
  let stdout = '';
  let stderr = '';
  jest.spyOn(process.stdout, 'write').mockImplementation(chunk => {
    stdout += String(chunk);
    return true;
  });
  jest.spyOn(process.stderr, 'write').mockImplementation(chunk => {
    stderr += String(chunk);
    return true;
  });

  await createCompletionCommand(getProgram).parseAsync(args, { from: 'user' });
  const exitCode = process.exitCode;
  jest.restoreAllMocks();

  return { exitCode, stdout, stderr };
}

afterEach(() => {
  process.exitCode = undefined;
});

describe('cognipipe completion', () => {
  it.each([
    ['bash', 'complete -F _cognipipe cognipipe'],
    ['zsh', '#compdef cognipipe'],
  ])('prints the %s script and exits 0', async (shell, expected) => {
    const { exitCode, stdout, stderr } = await run([shell]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain(expected);
    expect(stderr).toBe('');
  });

  it('completes the real program when run through it', async () => {
    let stdout = '';
    jest.spyOn(process.stdout, 'write').mockImplementation(chunk => {
      stdout += String(chunk);
      return true;
    });

    await program.parseAsync(['completion', 'bash'], { from: 'user' });
    jest.restoreAllMocks();

    expect(stdout).toContain('\n    run)\n');
    expect(stdout).toContain('\n    completion)\n');
  });

  it('reads the program it is given when it runs', async () => {
    const custom = new Command('cognipipe').addCommand(new Command('sentinel'));
    const { stdout } = await run(['bash'], () => custom);
    expect(stdout).toContain('sentinel)');
  });

  it.each([[['fish']], [['BASH']], [[]]])('rejects %j with exit 1', async args => {
    const { exitCode, stdout, stderr } = await run(args);
    expect(exitCode).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain('Supported shells: bash, zsh.');
  });
});
