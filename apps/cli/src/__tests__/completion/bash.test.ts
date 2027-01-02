import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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

/**
 * Sources a script in real bash, completes the last word and returns COMPREPLY.
 * This checks the candidate text only; pressTab checks what readline inserts.
 */
function complete(source: string, ...words: string[]): string[] {
  const file = join(dir, 'completion.sh');
  writeFileSync(file, source);
  const quote = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`;
  const quoted = words.map(quote).join(' ');
  // Readline's word breaks ":" and "=" sit next to their neighbours on the line.
  const line = words.reduce((text, word, i) => {
    const touches = /^[:=]$/.test(word) || /^[:=]$/.test(words[i - 1] ?? '');
    return i === 0 ? word : `${text}${touches ? '' : ' '}${word}`;
  }, '');
  const body = [
    `source '${file}'`,
    `COMP_WORDS=(${quoted})`,
    `COMP_CWORD=${words.length - 1}`,
    `COMP_LINE=${quote(line)}`,
    'COMP_POINT=${#COMP_LINE}',
    '_cognipipe',
    'printf "%s\\n" "${COMPREPLY[@]}"',
  ].join('\n');
  const result = spawnSync('bash', ['-c', body], { encoding: 'utf-8', cwd: dir });
  expect(result.stderr).toBe('');
  return result.stdout.split('\n').filter(Boolean).sort();
}

/** True for util-linux `script`, which gives bash the terminal readline needs. */
const hasTerminal = spawnSync('script', ['--version'], { encoding: 'utf-8' }).stdout?.includes(
  'util-linux',
);
const itTerminal = available && hasTerminal ? it : it.skip;

/** Types a line into interactive bash, presses Tab and returns the arguments run. */
function pressTab(typed: string): string[] {
  writeFileSync(join(dir, 'completion.sh'), script);
  const input = [
    'source ./completion.sh',
    'cognipipe() { printf \'%s\\n\' "$@" > args.txt; }',
    `${typed}\t`,
    'exit',
    '',
  ].join('\n');
  spawnSync('script', ['-qec', 'bash --norc --noprofile -i', '/dev/null'], {
    cwd: dir,
    input,
    timeout: 10_000,
    env: { ...process.env, HOME: dir, INPUTRC: '/dev/null', HISTFILE: '/dev/null' },
  });
  return readFileSync(join(dir, 'args.txt'), 'utf-8').split('\n').filter(Boolean);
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
      '--input',
      '--input-file',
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

  itBash('follows quotes through the whole word', () => {
    mkdirSync(join(dir, 'x:y'));
    writeFileSync(join(dir, 'x:y', 'a.yaml'), '');
    writeFileSync(join(dir, 'xy.yaml'), '');
    writeFileSync(join(dir, "it's.yaml"), '');

    expect(complete(script, 'cognipipe', 'run', '"x"y')).toEqual(['xy.yaml']);
    // Readline keeps what precedes an open quote or an unquoted ":".
    expect(complete(script, 'cognipipe', 'run', 'x"y')).toEqual(['y.yaml']);
    expect(complete(script, 'cognipipe', 'run', '"x":y/')).toEqual(['y/a.yaml']);
    expect(complete(script, 'cognipipe', 'run', "it\\'s")).toEqual(["it's.yaml"]);
    expect(complete(script, 'cognipipe', 'run', "$'x:")).toEqual(['x:y']);
  });

  itBash('offers a broken link whose name has a backslash', () => {
    symlinkSync(join(dir, 'missing'), join(dir, 'broken\\link.yaml'));

    expect(complete(script, 'cognipipe', 'run', 'broken\\\\')).toEqual(['broken\\link.yaml']);
  });

  itTerminal.each([
    ['cognipipe run lit', 'literal\\name.yaml'],
    ['cognipipe run "lit', 'literal\\name.yaml'],
    ["cognipipe run it\\'s", "it's.yaml"],
    ['cognipipe run x"y', 'xy.yaml'],
    ['cognipipe run "my dir"/f', 'my dir/flow.yaml'],
    ['cognipipe run "x":y/', 'x:y/a.yaml'],
    ["cognipipe run $'my dir/f", 'my dir/flow.yaml'],
    ['cognipipe run --output-file=x:y/', '--output-file=x:y/a.yaml'],
  ])('inserts the right word when Tab is pressed after %s', (typed, expected) => {
    mkdirSync(join(dir, 'x:y'));
    mkdirSync(join(dir, 'my dir'));
    for (const file of ['x:y/a.yaml', 'my dir/flow.yaml', 'literal\\name.yaml']) {
      writeFileSync(join(dir, file), '');
    }
    writeFileSync(join(dir, typed.includes("\\'") ? "it's.yaml" : 'xy.yaml'), '');

    expect(pressTab(typed)).toEqual(['run', expected]);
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
