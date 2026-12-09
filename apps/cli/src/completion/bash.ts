/**
 * @module completion/bash
 *
 * Renders a Bash completion function from a Commander-derived command tree.
 */
import type { CommandSpec, OptionSpec } from './spec.js';

/** Quotes arbitrary text as one Bash single-quoted word. */
function quoteBash(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function allFlags(options: OptionSpec[]): string {
  return options.flatMap(option => option.flags).join(' ');
}

function choiceCases(options: OptionSpec[]): string[] {
  return options
    .filter(option => option.takesValue && option.choices?.length)
    .flatMap(option => {
      const choices = option.choices ?? [];
      return option.flags.map(
        flag =>
          `      ${quoteBash(flag)})\n        COMPREPLY=( $(compgen -W ${quoteBash(choices.join(' '))} -- "$cur") )\n        return 0\n        ;;`,
      );
    });
}

function commandCases(commands: CommandSpec[], globalFlags: string): string[] {
  return commands.map(command => {
    const flags = [globalFlags, allFlags(command.options)].filter(Boolean).join(' ');
    const children = command.commands.map(child => child.name).join(' ');
    const words = [flags, children].filter(Boolean).join(' ');
    const fileCompletion = command.takesFile
      ? `\n      if [[ "$cur" != -* ]]; then\n        compopt -o filenames 2>/dev/null || true\n        while IFS= read -r candidate; do\n          if [[ -d "$candidate" || "$candidate" == *.yaml || "$candidate" == *.yml || "$candidate" == *.json ]]; then\n            COMPREPLY+=("$candidate")\n          fi\n        done < <(compgen -f -- "$cur")\n        return 0\n      fi`
      : '';

    return `    ${quoteBash(command.name)})\n      local command_words=${quoteBash(words)}\n      case "$prev" in\n${choiceCases(command.options).join('\n')}\n      esac${fileCompletion}\n      COMPREPLY=( $(compgen -W "$command_words" -- "$cur") )\n      return 0\n      ;;`;
  });
}

/**
 * Renders a standalone Bash completion script. It uses only Bash built-ins
 * and compgen, so the bash-completion package is not required.
 */
export function renderBashCompletion(spec: CommandSpec): string {
  const rootFlags = [allFlags(spec.options), '-h --help'].filter(Boolean).join(' ');
  const subcommands = spec.commands.map(command => command.name).join(' ');

  return `# Bash completion for ${spec.name}
_cognipipe() {
  local cur prev subcommand command_words candidate
  COMPREPLY=()
  cur="${'$'}{COMP_WORDS[COMP_CWORD]}"
  prev="${'$'}{COMP_WORDS[COMP_CWORD-1]}"

  if [[ ${'$'}COMP_CWORD -eq 1 ]]; then
    command_words=${quoteBash([rootFlags, subcommands].filter(Boolean).join(' '))}
    COMPREPLY=( $(compgen -W "$command_words" -- "$cur") )
    return 0
  fi

  subcommand="${'$'}{COMP_WORDS[1]}"
  case "$subcommand" in
${commandCases(spec.commands, rootFlags).join('\n')}
    *)
      COMPREPLY=()
      ;;
  esac
}

complete -F _cognipipe ${spec.name}
`;
}
