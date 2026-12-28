import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderBashCompletion } from '../../completion/bash.ts';
import { buildCommandSpec } from '../../completion/spec.ts';
import type { CommandSpec } from '../../completion/spec.ts';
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

const available = hasShell('bash');
if (!available) {
  process.stderr.write('Skipping bash behaviour tests: bash is not available.\n');
}
const itBash = available ? it : it.skip;
const script = renderBashCompletion(buildCommandSpec(program));
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cognipipe-bash-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Sources a script in real bash, completes the last word and returns COMPREPLY. */
function complete(source: string, ...words: string[]): string[] {
  const file = join(dir, 'completion.sh');
  writeFileSync(file, source);
  const quoted = words.map(word => `'${word}'`).join(' ');
  // Readline's word breaks ":" and "=" sit next to their neighbours on the line.
  const line = words.reduce((text, word, i) => {
    const touches = /^[:=]$/.test(word) || /^[:=]$/.test(words[i - 1] ?? '');
    return i === 0 ? word : `${text}${touches ? '' : ' '}${word}`;
  }, '');
  const body = [
    `source '${file}'`,
    `COMP_WORDS=(${quoted})`,
    `COMP_CWORD=${words.length - 1}`,
    `COMP_LINE='${line}'`,
    'COMP_POINT=${#COMP_LINE}',
    '_cognipipe',
    'printf "%s\\n" "${COMPREPLY[@]}"',
  ].join('\n');
  const result = spawnSync('bash', ['-c', body], { encoding: 'utf-8', cwd: dir });
  expect(result.stderr).toBe('');
  return result.stdout.split('\n').filter(Boolean).sort();
}

describe('renderBashCompletion', () => {
  it('registers _cognipipe for cognipipe', () => {
    expect(script.endsWith('complete -F _cognipipe cognipipe\n')).toBe(true);
  });

  it.each(program.commands.map(command => command.name()))('has a branch for "%s"', name => {
    expect(script).toContain(`\n    ${name})\n`);
  });

  itBash('passes bash -n', () => {
    const result = spawnSync('bash', ['-n'], { input: script, encoding: 'utf-8' });
    expect(result.status).toBe(0);
  });

  itBash('completes subcommands and global options', () => {
    expect(complete(script, 'cognipipe', '')).toEqual(expect.arrayContaining(['run', 'test']));
    expect(complete(script, 'cognipipe', '-')).toEqual(['--help', '--version', '-h', '-v']);
  });

  itBash('completes run options', () => {
    expect(complete(script, 'cognipipe', 'run', '--')).toEqual([
      '--help',
      '--output-file',
      '--verbose',
    ]);
  });

  itBash('offers workflow files and directories, and any file for --output-file', () => {
    for (const file of ['a.yaml', 'b.yml', 'c.json', 'notes.txt']) {
      writeFileSync(join(dir, file), '');
    }
    mkdirSync(join(dir, 'sub'));

    expect(complete(script, 'cognipipe', 'run', '')).toEqual(['a.yaml', 'b.yml', 'c.json', 'sub']);
    expect(complete(script, 'cognipipe', 'run', '--output-file', '')).toContain('notes.txt');
    expect(complete(script, 'cognipipe', 'run', '--output-file', '=')).toContain('notes.txt');
  });

  itBash('completes option choices, including after "="', () => {
    const source = renderBashCompletion(fabricatedSpec('demo', ['npm', 'pnpm']));
    expect(complete(source, 'cognipipe', 'init', '-p', '')).toEqual(['npm', 'pnpm']);
    expect(complete(source, 'cognipipe', 'init', '--package-manager', '=', 'p')).toEqual(['pnpm']);
    expect(complete(source, 'cognipipe', 'init', '--label', '')).toEqual([]);
  });

  itBash('rebuilds words that bash split at ":" and "="', () => {
    for (const folder of ['x:y', 'k=v']) {
      mkdirSync(join(dir, folder));
      writeFileSync(join(dir, folder, 'a.yaml'), '');
    }

    // Only the text after the last break is returned: readline keeps the rest.
    expect(complete(script, 'cognipipe', 'run', 'x', ':', 'y/a')).toEqual(['y/a.yaml']);
    expect(complete(script, 'cognipipe', 'run', 'k', '=', 'v/')).toEqual(['v/a.yaml']);
    expect(complete(script, 'cognipipe', 'run', '--output-file', '=', 'x', ':')).toEqual(['y']);
  });

  itBash('strips the typed prefix when bash did not split the word', () => {
    // bash 3.2 keeps "x:y/a" in one COMP_WORDS entry, but readline still breaks at ":".
    mkdirSync(join(dir, 'x:y'));
    writeFileSync(join(dir, 'x:y', 'a.yaml'), '');

    expect(complete(script, 'cognipipe', 'run', 'x:y/a')).toEqual(['y/a.yaml']);
    expect(complete(script, 'cognipipe', 'run', 'x\\:y/a')).toEqual(['x:y/a.yaml']);
  });

  itBash('matches file names typed with a backslash or an opening quote', () => {
    writeFileSync(join(dir, 'my flow.yaml'), '');

    expect(complete(script, 'cognipipe', 'run', 'my\\ f')).toEqual(['my flow.yaml']);
    expect(complete(script, 'cognipipe', 'run', '"my f')).toEqual(['my flow.yaml']);
  });

  itBash('keeps a literal backslash in a file name', () => {
    writeFileSync(join(dir, 'literal\\name.yaml'), '');

    for (const typed of ['literal\\\\n', '"literal\\n', '"literal\\\\n']) {
      expect(complete(script, 'cognipipe', 'run', typed)).toEqual(['literal\\name.yaml']);
    }
  });

  itBash('keeps command paths apart when names contain ":"', () => {
    const leaf = { description: '', options: [], commands: [], takesFile: false };
    const source = renderBashCompletion({
      ...leaf,
      name: 'cognipipe',
      commands: [
        { ...leaf, name: 'a:b', commands: [{ ...leaf, name: 'c', argChoices: ['first'] }] },
        { ...leaf, name: 'a', commands: [{ ...leaf, name: 'b:c', argChoices: ['second'] }] },
      ],
    });

    expect(complete(source, 'cognipipe', 'a:b', 'c', '')).toEqual(['first']);
    expect(complete(source, 'cognipipe', 'a', 'b:c', '')).toEqual(['second']);
  });

  it('switches on filename quoting on bash 3.2, which has no compopt', () => {
    expect(script).toContain('|| compgen -f /non-existing-dir/');
  });

  itBash('completes nested commands, aliases and argument choices', () => {
    const leaf = { description: '', options: [], commands: [], takesFile: false };
    const format = { flags: ['--format'], description: '', takesValue: true, choices: ['json'] };
    const profile = { flags: ['--profile'], description: '', takesValue: true };
    const source = renderBashCompletion({
      ...leaf,
      name: 'cognipipe',
      commands: [
        {
          ...leaf,
          name: 'config',
          aliases: ['cfg'],
          options: [profile],
          commands: [
            { ...leaf, name: 'get', options: [format] },
            { ...leaf, name: 'use', argChoices: ['dev', 'prod'] },
          ],
        },
      ],
    });

    expect(complete(source, 'cognipipe', 'config', '')).toEqual(['get', 'use']);
    expect(complete(source, 'cognipipe', 'config', 'get', '--')).toEqual(['--format']);
    expect(complete(source, 'cognipipe', 'cfg', 'get', '--format', '')).toEqual(['json']);
    expect(complete(source, 'cognipipe', 'config', '--profile', 'get', '')).toEqual(['get', 'use']);
    expect(complete(source, 'cognipipe', 'config', 'use', '')).toEqual(['dev', 'prod']);
  });

  itBash('completes the shell names and the commands help can describe', () => {
    expect(complete(script, 'cognipipe', 'completion', '')).toEqual(['bash', 'zsh']);
    expect(complete(script, 'cognipipe', 'help', '')).toEqual(['completion', 'run', 'test']);
  });

  itBash('never executes text from descriptions or choices', () => {
    const marker = join(dir, 'pwned');
    const source = renderBashCompletion(fabricatedSpec(hostileText(marker), ['npm'], marker));

    expect(spawnSync('bash', ['-n'], { input: source }).status).toBe(0);
    expect(source).not.toMatch(/(?<!\\)\$\((?!compgen |\()/);
    expect(complete(source, 'cognipipe', '')).toContain('init');
    expect(complete(source, 'cognipipe', 'init', '-p', '')).toEqual(['npm']);
    expect(existsSync(marker)).toBe(false);
  });
});
