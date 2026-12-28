import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCommandSpec } from '../../completion/spec.ts';
import type { CommandSpec } from '../../completion/spec.ts';
import { renderZshCompletion } from '../../completion/zsh.ts';
import { program } from '../../index.ts';

/** True when the shell can be spawned; used to skip shell tests. */
function hasShell(shell: string): boolean {
  return spawnSync(shell, ['-c', 'exit 0']).status === 0;
}

/** A program with choices, a free-form value option and a file argument. */
function fabricatedSpec(text: string, choices: string[], marker = ''): CommandSpec {
  return {
    name: 'cognipipe',
    description: text,
    options: [{ flags: ['-x', '--xray'], description: text, takesValue: false }],
    commands: [
      {
        name: 'init',
        description: text,
        options: [
          {
            flags: ['-p', '--package-manager'],
            description: text,
            takesValue: true,
            choices: marker === '' ? choices : [...choices, `$(touch\${IFS}${marker})`],
          },
          { flags: ['--label'], description: text, takesValue: true },
        ],
        commands: [],
        takesFile: true,
      },
    ],
    takesFile: false,
  };
}

/** Help text that would break or inject a script if it were not escaped. */
function hostileText(marker: string): string {
  return `"double" 'single' $(rm -rf /) $(touch ${marker}) \`touch ${marker}\` a: [b]\nnext`;
}

const available = hasShell('zsh');
if (!available) {
  process.stderr.write('Skipping zsh behaviour tests: zsh is not installed.\n');
}
const itZsh = available ? it : it.skip;
const script = renderZshCompletion(buildCommandSpec(program));
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cognipipe-zsh-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('renderZshCompletion', () => {
  it('starts with #compdef and handles both ways of loading', () => {
    expect(script.startsWith('#compdef cognipipe\n')).toBe(true);
    expect(script).toContain('if [ "$funcstack[1]" = "_cognipipe" ]; then');
    expect(script).toContain('compdef _cognipipe cognipipe');
  });

  it.each(program.commands.map(command => command.name()))('lists and handles "%s"', name => {
    expect(script).toContain(`\n    '${name}:`);
    expect(script).toContain(`\n        ${name})\n`);
  });

  it('offers only workflow files and directories for a workflow argument', () => {
    expect(script).toContain("_path_files -g '*.(yaml|yml|json)(-.) *(-/)'");
  });

  it('renders choices and escapes descriptions', () => {
    const source = renderZshCompletion(fabricatedSpec("it's a: [test]", ['npm', 'a:b']));
    expect(source).toContain(':package-manager:(npm a\\:b)');
    expect(source).toContain("it'\\''s a\\: \\[test\\]");
  });

  it('completes nested subcommand names and handles a command with nothing to complete', () => {
    const leaf = { description: '', options: [], commands: [], takesFile: false };
    const source = renderZshCompletion({
      ...leaf,
      name: 'cognipipe',
      commands: [
        { ...leaf, name: 'config', commands: [{ ...leaf, name: 'get' }] },
        { ...leaf, name: 'noop' },
      ],
    });

    expect(source).toContain('\n        config)\n          _cognipipe__config\n');
    expect(source).toContain('\n_cognipipe__config() {\n');
    expect(source).toContain("\n    'get:'");
    expect(source).toContain('\n        noop)\n          ;;\n');
  });

  it('escapes colons in command names and dispatches aliases', () => {
    const leaf = { description: 'd', options: [], commands: [], takesFile: false };
    const source = renderZshCompletion({
      ...leaf,
      name: 'cognipipe',
      commands: [{ ...leaf, name: 'db:migrate', aliases: ['dbm'] }],
    });

    expect(source).toContain("'db\\:migrate:d'");
    expect(source).toContain('\n        db:migrate|dbm)\n');
  });

  it('gives every command path its own function', () => {
    const leaf = { description: '', options: [], commands: [], takesFile: false };
    const parent = (name: string) => ({ ...leaf, name, commands: [{ ...leaf, name: 'up' }] });
    const source = renderZshCompletion({
      ...leaf,
      name: 'cognipipe',
      commands: [
        ...['db:migrate', 'db-migrate', 'a__b'].map(parent),
        { ...leaf, name: 'a', commands: [parent('b')] },
      ],
    });
    const names = [...source.matchAll(/^(\S+)\(\) \{$/gm)].map(match => match[1]);

    expect(names).toHaveLength(new Set(names).size);
    expect(names).toContain('_cognipipe__db_3amigrate');
    expect(names).toContain('_cognipipe__a_5f_5fb');
  });

  it('leaves out a choice that a shell would expand', () => {
    const source = renderZshCompletion(fabricatedSpec('demo', ['npm'], '/tmp/marker'));

    expect(source).toContain(':package-manager:(npm)');
    expect(source).not.toContain('$(touch');
  });

  itZsh('passes zsh -n', () => {
    const result = spawnSync('zsh', ['-n'], { input: script, encoding: 'utf-8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  itZsh('never executes text from descriptions or choices', () => {
    const marker = join(dir, 'pwned');
    const source = renderZshCompletion(fabricatedSpec(hostileText(marker), ['npm'], marker));

    expect(spawnSync('zsh', ['-n'], { input: source }).status).toBe(0);
    // Stubbed builtins let the function body run without a live completion.
    const stubs = '_arguments() { state=command }; _describe() { : }; compdef() { : }\n';
    const result = spawnSync('zsh', ['-f'], { input: `${stubs}${source}_cognipipe\n` });
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });
});
