import { describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { Command, Option } from 'commander';
import { renderZshCompletion } from '../../completion/zsh.js';
import { buildCommandSpec } from '../../completion/spec.js';

const program = new Command('cognipipe')
  .description('Workflow CLI')
  .option('-v, --version', 'Show version')
  .addCommand(
    new Command('run')
      .description('Run a workflow')
      .argument('<workflow-file>')
      .option('--verbose', 'Show details')
      .addOption(new Option('--package-manager <manager>', 'Package manager').choices(['pnpm', 'npm'])),
  )
  .addCommand(new Command('test').description('Validate a workflow').argument('<workflow-file>'));

const zshAvailable = spawnSync('zsh', ['--version'], { encoding: 'utf8' }).status === 0;

describe('renderZshCompletion', () => {
  const script = renderZshCompletion(buildCommandSpec(program));

  it('uses the Zsh completion protocol and lists live commands', () => {
    expect(script.startsWith('#compdef cognipipe')).toBe(true);
    expect(script).toContain('_arguments');
    expect(script).toContain('_describe');
    expect(script).toContain("'run:Run a workflow'");
    expect(script).toContain('compdef _cognipipe cognipipe');
    expect(script).toContain('pnpm npm');
  });

  if (zshAvailable) {
    it('passes Zsh syntax validation', () => {
      const result = spawnSync('zsh', ['-n'], { input: script, encoding: 'utf8' });
      expect(result.status).toBe(0);
    });
  } else {
    it.skip('validates Zsh syntax when Zsh is unavailable', () => undefined);
  }

  it('escapes hostile descriptions inside quoted completion specifications', () => {
    const hostileDescription = ["quotes", "'", '"', '$(touch /tmp/cognipipe-pwned)', '`cmd`', ': newline\nnext'].join(' ');
    const hostile = new Command('cognipipe').addCommand(
      new Command('run').description(hostileDescription),
    );
    const output = renderZshCompletion(buildCommandSpec(hostile));
    const result = spawnSync('zsh', ['-n'], { input: output, encoding: 'utf8' });

    if (zshAvailable) {
      expect(result.status).toBe(0);
    }
  });
});
