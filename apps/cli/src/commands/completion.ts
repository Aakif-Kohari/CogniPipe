/**
 * @module completion
 *
 * Implements `cognipipe completion <bash|zsh>`: prints a completion script,
 * generated from the live Commander program, to stdout.
 */
import { Argument, Command } from 'commander';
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
  // choices() lets completion offer the shell names. argParser() then replaces
  // Commander's own validation, so the action below reports unsupported shells.
  const shellArgument = new Argument('[shell]', 'bash or zsh')
    .choices([...RENDERERS.keys()])
    .argParser((value: string) => value);

  return new Command('completion')
    .description('Print a shell completion script for bash or zsh')
    .addArgument(shellArgument)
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
