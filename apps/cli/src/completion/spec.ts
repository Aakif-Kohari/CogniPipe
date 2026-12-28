/**
 * @module spec
 *
 * Turns a live Commander program into a plain CommandSpec tree. The bash and zsh
 * renderers read this tree, so a command registered in src/index.ts is completed
 * without any change to the completion code.
 */
import type { Command, Option } from 'commander';

/** A completable option: its flags, help text and value metadata. */
export interface OptionSpec {
  /** Short and long flags, e.g. ['-v', '--version']. */
  flags: string[];
  /** Help text from Commander. Renderers must escape it. */
  description: string;
  /** True when the option takes a value, e.g. --output-file <path>. */
  takesValue: boolean;
  /** Allowed values when the option declares choices. */
  choices?: readonly string[];
}

/** A completable command with its options and subcommands. */
export interface CommandSpec {
  name: string;
  description: string;
  options: OptionSpec[];
  commands: CommandSpec[];
  /** Other names the command answers to. */
  aliases?: string[];
  /** Allowed values of the first positional argument, when it declares choices. */
  argChoices?: readonly string[];
  /** True when a positional argument name suggests a file, e.g. <workflow-file>. */
  takesFile: boolean;
}

/** Characters that are inert when a shell expands a completion word list. */
const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

/**
 * True when `word` can be placed in a generated script as a completion word.
 * Escaping is not enough here: `compgen -W` and zsh value actions expand their
 * word lists a second time, so anything outside this set is left out.
 */
export function isSafeWord(word: string): boolean {
  return SAFE_WORD.test(word);
}

function buildOptionSpec(option: Option): OptionSpec {
  const spec: OptionSpec = {
    flags: [option.short, option.long].filter((flag): flag is string => flag !== undefined),
    description: option.description,
    takesValue: option.required || option.optional,
  };
  if (option.argChoices !== undefined) {
    spec.choices = [...option.argChoices];
  }
  return spec;
}

/**
 * Builds a CommandSpec tree from a Commander program.
 * Commander's Help view is used so that hidden commands and options are skipped,
 * and the implicit `help` command and `-h, --help` option are included.
 */
export function buildCommandSpec(program: Command): CommandSpec {
  const help = program.createHelp();
  const spec: CommandSpec = {
    name: program.name(),
    description: program.description(),
    options: help.visibleOptions(program).map(buildOptionSpec),
    commands: help.visibleCommands(program).map(buildCommandSpec),
    takesFile: program.registeredArguments.some(argument => /file|path/i.test(argument.name())),
  };
  if (program.aliases().length > 0) {
    spec.aliases = [...program.aliases()];
  }
  const choices = program.registeredArguments[0]?.argChoices;
  if (choices !== undefined) {
    spec.argChoices = [...choices];
  }
  // `help <command>` takes the name of one of its sibling commands.
  const helpCommand = spec.commands.find(command => command.name === 'help');
  if (helpCommand !== undefined) {
    helpCommand.argChoices = spec.commands
      .filter(command => command !== helpCommand)
      .map(command => command.name);
  }
  return spec;
}
