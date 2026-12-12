import { describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { Command, Option } from 'commander';
import { renderBashCompletion } from '../../completion/bash.js';
import { buildCommandSpec } from '../../completion/spec.js';

const program = new Command('cognipipe')
  .description('Workflow CLI')
  .option('-v, --version', 'Show version')
  .addCommand(
    new Command('run')
      .description('Run a workflow')
      .argument('<workflow-file>')
      .option('--verbose', 'Show details')
      .addOption(
        new Option('--package-manager <manager>', 'Package manager').choices(['pnpm', 'npm']),
      ),
  )
  .addCommand(new Command('test').description('Validate a workflow').argument('<workflow-file>'));

const bashAvailable = spawnSync('bash', ['--version'], { encoding: 'utf8' }).status === 0;

describe('renderBashCompletion', () => {
  const script = renderBashCompletion(buildCommandSpec(program));

  it('registers a standalone completion function and the live commands', () => {
    expect(script).toContain('complete -F _cognipipe cognipipe');
    expect(script).toContain('run');
    expect(script).toContain('test');
    expect(script).toContain('--verbose');
  });

  if (bashAvailable) {
    it('passes Bash syntax validation and completes commands, options, and choices', () => {
      const syntax = spawnSync('bash', ['-n'], { input: script, encoding: 'utf8' });
      expect(syntax.status).toBe(0);

      const behaviorScript = `${script}
COMP_WORDS=(cognipipe ""); COMP_CWORD=1; _cognipipe; printf "%s\n" "\${COMPREPLY[@]}"
COMP_WORDS=(cognipipe run --); COMP_CWORD=2; _cognipipe; printf "%s\n" "\${COMPREPLY[@]}"
COMP_WORDS=(cognipipe run --package-manager ""); COMP_CWORD=3; _cognipipe; printf "%s\n" "\${COMPREPLY[@]}"`;
      const behavior = spawnSync('bash', ['-c', behaviorScript], { encoding: 'utf8' });
      expect(behavior.status).toBe(0);
      expect(behavior.stdout).toContain('run');
      expect(behavior.stdout).toContain('test');
      expect(behavior.stdout).toContain('--verbose');
      expect(behavior.stdout).toContain('pnpm');
      expect(behavior.stdout).toContain('npm');
    });
  } else {
    it.skip('validates Bash syntax and behavior when Bash is unavailable', () => undefined);
  }

  it('does not allow shell metacharacters in descriptions to escape generated literals', () => {
    const hostileDescription = [
      'quotes',
      "'",
      '"',
      '$(touch /tmp/cognipipe-pwned)',
      '`cmd`',
      ': newline\nnext',
    ].join(' ');
    const hostile = new Command('cognipipe').addCommand(
      new Command('run').description(hostileDescription),
    );
    const output = renderBashCompletion(buildCommandSpec(hostile));
    const syntax = spawnSync('bash', ['-n'], { input: output, encoding: 'utf8' });

    if (bashAvailable) {
      expect(syntax.status).toBe(0);
    }
  });
});
