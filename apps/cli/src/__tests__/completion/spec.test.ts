import { describe, expect, it } from '@jest/globals';
import { Command, Option } from 'commander';
import { buildCommandSpec, isSafeWord } from '../../completion/spec.ts';
import { program } from '../../index.ts';

describe('buildCommandSpec', () => {
  const spec = buildCommandSpec(program);
  const find = (name: string) => spec.commands.find(command => command.name === name);

  it('lists every command of the real program', () => {
    const names = spec.commands.map(command => command.name);
    expect(names).toEqual(expect.arrayContaining(program.commands.map(c => c.name())));
    expect(names).toEqual(expect.arrayContaining(['run', 'test', 'completion', 'help']));
  });

  it('marks only file arguments with takesFile', () => {
    expect(find('run')?.takesFile).toBe(true);
    expect(find('test')?.takesFile).toBe(true);
    expect(find('completion')?.takesFile).toBe(false);
  });

  it('captures global and command options', () => {
    expect(spec.options.flatMap(o => o.flags)).toEqual(['-v', '--version', '-h', '--help']);
    expect(find('run')?.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flags: ['--verbose'], takesValue: false }),
        expect.objectContaining({ flags: ['--output-file'], takesValue: true }),
      ]),
    );
  });

  it('captures the choices of the completion argument and of help', () => {
    expect(find('completion')?.argChoices).toEqual(['bash', 'zsh']);
    expect(find('help')?.argChoices).toEqual(program.commands.map(c => c.name()));
  });

  it('captures aliases', () => {
    const demo = new Command('demo');
    demo.command('install').alias('i');

    expect(buildCommandSpec(demo).commands[0]?.aliases).toEqual(['i']);
  });

  it('captures choices and skips hidden commands and options', () => {
    const demo = new Command('demo')
      .addOption(
        new Option('-p, --package-manager <name>', 'Manager').choices(['npm', 'pnpm', 'yarn']),
      )
      .addOption(new Option('--secret', 'Hidden').hideHelp());
    demo.command('internal', { hidden: true });

    const result = buildCommandSpec(demo);
    expect(result.options[0]?.choices).toEqual(['npm', 'pnpm', 'yarn']);
    expect(result.options.flatMap(o => o.flags)).not.toContain('--secret');
    expect(result.commands.map(c => c.name)).not.toContain('internal');
  });
});

describe('isSafeWord', () => {
  it.each(['npm', '--package-manager', 'a:b', '@scope/pkg'])('accepts %s', word => {
    expect(isSafeWord(word)).toBe(true);
  });

  it.each(['', 'two words', '$(id)', '`id`', 'a"b', "a'b", '*'])('rejects %j', word => {
    expect(isSafeWord(word)).toBe(false);
  });
});
