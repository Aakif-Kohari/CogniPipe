import { describe, expect, it } from '@jest/globals';
import { Command, Option } from 'commander';
import { buildCommandSpec } from '../../completion/spec.js';
import { program } from '../../index.js';

describe('buildCommandSpec', () => {
  it('reads registered commands, options, choices, and file arguments from Commander', () => {
    const spec = buildCommandSpec(program);
    const run = spec.commands.find(command => command.name === 'run');
    const test = spec.commands.find(command => command.name === 'test');

    expect(spec.name).toBe('cognipipe');
    expect(spec.options.map(option => option.flags)).toContainEqual(['-v', '--version']);
    expect(run?.takesFile).toBe(true);
    expect(test?.takesFile).toBe(true);
    expect(run?.options.map(option => option.flags)).toContainEqual(['--verbose']);
  });

  it('captures declared choices and skips hidden commands and options', () => {
    const root = new Command('example');
    const child = new Command('visible').argument('<workflow-file>');
    child.addOption(new Option('--package-manager <manager>').choices(['pnpm', 'npm']));
    child.addOption(new Option('--secret').hideHelp());
    root.addCommand(child);
    root.addCommand(new Command('hidden').hideHelp());

    const spec = buildCommandSpec(root);

    expect(spec.commands).toHaveLength(1);
    expect(spec.commands[0]?.takesFile).toBe(true);
    expect(spec.commands[0]?.options).toEqual([
      {
        flags: ['--package-manager'],
        description: '',
        takesValue: true,
        choices: ['pnpm', 'npm'],
      },
    ]);
  });
});
