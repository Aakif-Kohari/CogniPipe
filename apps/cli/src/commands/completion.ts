/**
 * @module commands/completion
 *
 * Implements `cognipipe completion <bash|zsh>` and prints a generated
 * completion script without executing or modifying shell configuration.
 */
import { Command } from 'commander';
import { renderBashCompletion } from '../completion/bash.js';
import { buildCommandSpec } from '../completion/spec.js';
import { renderZshCompletion } from '../completion/zsh.js';

/** Creates the shell-completion command using a lazily supplied root program. */
export function createCompletionCommand(getProgram: () => Command): Command {
  return new Command('completion')
    .description('Print shell completion scripts')
    .argument('[shell]', 'Shell to generate completions for (bash or zsh)')
    .action((shell?: string) => {
      if (shell !== 'bash' && shell !== 'zsh') {
        process.stderr.write('Supported shells: bash, zsh\n');
        process.exitCode = 1;
        return;
      }

      const spec = buildCommandSpec(getProgram());
      const script = shell === 'bash'
        ? renderBashCompletion(spec)
        : renderZshCompletion(spec);

      process.stdout.write(script);
      process.exitCode = 0;
    });
}
