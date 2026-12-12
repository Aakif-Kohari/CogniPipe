/**
 * @module completion/spec
 *
 * Converts Commander commands into a serializable description used by the
 * Bash and Zsh completion-script renderers.
 */
import { Option, type Argument, type Command } from 'commander';

/** A Commander option in a shell-independent form. */
export interface OptionSpec {
  flags: string[];
  description: string;
  takesValue: boolean;
  choices?: readonly string[];
}

/** The completion-relevant portion of a Commander command tree. */
export interface CommandSpec {
  name: string;
  description: string;
  options: OptionSpec[];
  commands: CommandSpec[];
  takesFile: boolean;
}

type HiddenCommand = Command & { _hidden?: boolean };

/** Returns whether a Commander command or option is hidden from help. */
function isHidden(item: Command | Option): boolean {
  return item instanceof Option ? item.hidden : Boolean((item as HiddenCommand)._hidden);
}

/** Extracts option flags without relying on Commander’s display formatting. */
function optionFlags(option: Option): string[] {
  return option.flags.match(/-{1,2}[A-Za-z0-9][A-Za-z0-9-]*/g) ?? [];
}

/** Determines whether a positional argument represents a file or path. */
function hasFileArgument(args: readonly Argument[]): boolean {
  return args.some(argument => /(?:file|path|workflow)/i.test(argument.name()));
}

/**
 * Builds a completion specification from the live Commander program.
 *
 * Hidden commands and options are omitted so generated completions stay in
 * sync with what the CLI actually exposes to users.
 */
export function buildCommandSpec(program: Command): CommandSpec {
  const options = program.options
    .filter(option => !isHidden(option))
    .map(option => {
      const flags = optionFlags(option);
      const choices = option.argChoices;

      return {
        flags,
        description: option.description,
        takesValue: Boolean(option.required || option.optional),
        ...(choices && choices.length > 0 ? { choices: [...choices] } : {}),
      };
    });

  return {
    name: program.name(),
    description: program.description(),
    options,
    commands: program.commands.filter(command => !isHidden(command)).map(buildCommandSpec),
    takesFile: hasFileArgument(program.registeredArguments),
  };
}
