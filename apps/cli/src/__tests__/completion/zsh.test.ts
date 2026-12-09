import { describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { Command } from 'commander';
import { renderZshCompletion } from '../../completion/zsh.js';
import { buildCommandSpec } from '../../completion/spec.js';

const program = new Command('cognipipe')
  .description('Workflow CLI')
  .option('-v, --version', 'Show version')
  .addCommand(new Command('run').description('Run a workflow').argument('<workflow-file>').option('--verbose', 'Show details'))
  .addCommand(new Command('test').description('Validate a workflow').argument('<workflow-file>'));

describe('renderZshCompletion', () => {
  const script = renderZshCompletion(buildCommandSpec(program));

  it('uses the Zsh completion protocol and lists live commands', () => {
    expect(script.startsWith('#compdef cognipipe')).toBe(true);
    expect(script).toContain('_arguments');
    expect(script).toContain('_describe');
    expect(script).toContain("'run:Run a workflow'");
    expect(script).toContain('compdef _cognipipe cognipipe');
  });

  it('passes Zsh syntax validation when Zsh is available', () => {
    const result = spawnSync('zsh', ['-n'], { input: script, encoding: 'utf8' });
    if (result.error?.code === 'ENOENT') {
      return;
    }
    expect(result.status).toBe(0);
  });

  it('escapes hostile descriptions inside quoted completion specifications', () => {
    const hostile = new Command('cognipipe').addCommand(
      new Command('run').description("quotes ' \" $(touch /tmp/cognipipe-pwned) `cmd` : newline\nnext"),
    );
    const output = renderZshCompletion(buildCommandSpec(hostile));
    const result = spawnSync('zsh', ['-n'], { input: output, encoding: 'utf8' });

    if (result.error?.code !== 'ENOENT') {
      expect(result.status).toBe(0);
    }
  });
});
