/**
 * @module completion
 *
 * Implements `cognipipe completion <bash|zsh>`: prints a completion script,
 * generated from the live Commander program, to stdout.
 */
import { Command } from 'commander';
import { renderBashCompletion } from '../completion/bash.js';
import { buildCommandSpec } from '../completion/spec.js';
import { renderZshCompletion } from '../completion/zsh.js';

const RENDERERS = new Map([
  ['bash', renderBashCompletion],
  ['zsh', renderZshCompletion],
]);

/**
 * Creates the `completion` subcommand. The program is passed as a getter so that
 * this module does not import src/index.ts, which would be a circular import.
 */
export function createCompletionCommand(getProgram: () => Command): Command {
  return new Command('completion')
    .description('Print a shell completion script for bash or zsh')
    .argument('[shell]', 'bash or zsh')
    .action((shell?: string) => {
      const render = RENDERERS.get(shell ?? '');
      if (render === undefined) {
        const problem = shell === undefined ? 'Missing shell' : `Unsupported shell "${shell}"`;
        const supported = [...RENDERERS.keys()].join(', ');
        process.stderr.write(`❌ ${problem}. Supported shells: ${supported}.\n`);
        process.exitCode = 1;
        return;
      }

      process.stdout.write(render(buildCommandSpec(getProgram())));
      process.exitCode = 0;
    });
}
