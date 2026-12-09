import { describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { Command } from 'commander';
import { renderBashCompletion } from '../../completion/bash.js';
import { buildCommandSpec } from '../../completion/spec.js';

const program = new Command('cognipipe')
  .description('Workflow CLI')
  .option('-v, --version', 'Show version')
  .addCommand(new Command('run').description('Run a workflow').argument('<workflow-file>').option('--verbose', 'Show details'))
  .addCommand(new Command('test').description('Validate a workflow').argument('<workflow-file>'));

describe('renderBashCompletion', () => {
  const script = renderBashCompletion(buildCommandSpec(program));

  it('registers a standalone completion function and the live commands', () => {
    expect(script).toContain('complete -F _cognipipe cognipipe');
    expect(script).toContain("'run'");
    expect(script).toContain("'test'");
    expect(script).toContain("'--verbose'");
  });

  it('passes Bash syntax validation and completes commands and options when Bash is available', () => {
    const syntax = spawnSync('bash', ['-n'], { input: script, encoding: 'utf8' });
    if (syntax.error?.code === 'ENOENT') {
      return;
    }
    expect(syntax.status).toBe(0);

    const behavior = spawnSync(
      'bash',
      ['-c', 'source /dev/stdin; COMP_WORDS=(cognipipe ""); COMP_CWORD=1; _cognipipe; printf "%s\\n" "${COMPREPLY[@]}"; COMP_WORDS=(cognipipe run --); COMP_CWORD=2; _cognipipe; printf "%s\\n" "${COMPREPLY[@]}"'],
      { input: script, encoding: 'utf8' },
    );
    expect(behavior.status).toBe(0);
    expect(behavior.stdout).toContain('run');
    expect(behavior.stdout).toContain('test');
    expect(behavior.stdout).toContain('--verbose');
  });

  it('does not allow shell metacharacters in descriptions to escape generated literals', () => {
    const hostile = new Command('cognipipe').addCommand(
      new Command('run').description("quotes ' \" $(touch /tmp/cognipipe-pwned) `cmd` : newline\nnext"),
    );
    const output = renderBashCompletion(buildCommandSpec(hostile));
    const syntax = spawnSync('bash', ['-n'], { input: output, encoding: 'utf8' });

    if (syntax.error?.code !== 'ENOENT') {
      expect(syntax.status).toBe(0);
    }
  });
});
