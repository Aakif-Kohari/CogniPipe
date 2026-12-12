import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Command } from 'commander';
import { createCompletionCommand } from '../../commands/completion.js';

describe('cognipipe completion', () => {
  const root = new Command('cognipipe')
    .option('-v, --version', 'Show version')
    .addCommand(new Command('run').argument('<workflow-file>'));

  afterEach(() => {
    process.exitCode = undefined;
    jest.restoreAllMocks();
  });

  it.each(['bash', 'zsh'])('prints the %s script and exits successfully', async shell => {
    const write = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const command = createCompletionCommand(() => root);

    await command.parseAsync([shell], { from: 'user' });

    expect(write).toHaveBeenCalledWith(expect.stringContaining(shell === 'bash' ? 'complete -F' : '#compdef'));
    expect(process.exitCode).toBe(0);
  });

  it.each(['fish', 'BASH', undefined])('rejects unsupported shell %s without writing to stdout', async shell => {
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const command = createCompletionCommand(() => root);

    await command.parseAsync(shell === undefined ? [] : [shell], { from: 'user' });

    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Supported shells: bash, zsh'));
    expect(process.exitCode).toBe(1);
  });
});
