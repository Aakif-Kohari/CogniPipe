/**
 * @module csv.test
 *
 * Unit tests for the pure RFC 4180 tokenizer: quoting, "" escapes, embedded
 * newlines, CRLF/LF, BOM stripping, trailing-newline handling, custom
 * delimiters, error cases, and CPU-time performance guards.
 * Everything is in-memory — no network, no fixtures on disk.
 */

import { cpuUsage } from 'node:process';
import { parseCsv } from '../src/csv';
import { COGNIPIPE_ERROR_CODES, isCogniPipeError } from '@cognipipe/core';

/**
 * CPU milliseconds this process consumed while `run` executed.
 *
 * Deliberately not `performance.now()`: wall time includes every millisecond the
 * OS descheduled this worker, and `turbo run test` runs a dozen packages at once.
 * That inflated a ~0.5 s parse past a 1 s wall budget even on the fastest of
 * three runs. CPU time does not accrue while the process is off-core, so it
 * measures the parser's work rather than the machine's load. Jest gives each
 * test file its own worker process and `run` is synchronous, so the delta covers
 * this call and nothing else.
 */
function cpuMs(run: () => unknown): number {
  const before = cpuUsage();
  run();
  const delta = cpuUsage(before);
  return (delta.user + delta.system) / 1000;
}

/** Fastest of `attempts` runs, in CPU milliseconds. */
function fastestCpuMs(attempts: number, run: () => unknown): number {
  let fastest = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    fastest = Math.min(fastest, cpuMs(run));
  }
  return fastest;
}

describe('parseCsv', () => {
  describe('basic parsing', () => {
    it('parses simple rows', () => {
      expect(parseCsv('a,b\n1,2')).toEqual([
        ['a', 'b'],
        ['1', '2'],
      ]);
    });

    it('returns [] for an empty string', () => {
      expect(parseCsv('')).toEqual([]);
    });

    it('returns [] for a single newline', () => {
      expect(parseCsv('\n')).toEqual([]);
    });

    it('returns [] for BOM-only input', () => {
      expect(parseCsv('﻿')).toEqual([]);
    });

    it('keeps empty cells, including a trailing one', () => {
      expect(parseCsv('a,,c\nd,\n')).toEqual([
        ['a', '', 'c'],
        ['d', ''],
      ]);
    });

    it('does not pad or trim rows — header semantics belong to the node', () => {
      expect(parseCsv('a,b\n1')).toEqual([['a', 'b'], ['1']]);
    });

    it('keeps surrounding spaces in unquoted cells', () => {
      expect(parseCsv(' a , b ')).toEqual([[' a ', ' b ']]);
    });
  });

  describe('line endings, BOM and trailing newline', () => {
    it('strips a leading UTF-8 BOM', () => {
      expect(parseCsv('﻿a,b\n1,2')).toEqual([
        ['a', 'b'],
        ['1', '2'],
      ]);
    });

    it('ignores exactly one trailing LF', () => {
      expect(parseCsv('a,b\n1,2\n')).toEqual([
        ['a', 'b'],
        ['1', '2'],
      ]);
    });

    it('ignores exactly one trailing CRLF', () => {
      expect(parseCsv('a,b\n1,2\r\n')).toEqual([
        ['a', 'b'],
        ['1', '2'],
      ]);
    });

    it('keeps the empty final record when two newlines trail', () => {
      expect(parseCsv('a\n\n')).toEqual([['a'], ['']]);
    });

    it('handles CRLF record separators', () => {
      expect(parseCsv('a,b\r\n1,2\r\n3,4')).toEqual([
        ['a', 'b'],
        ['1', '2'],
        ['3', '4'],
      ]);
    });

    it('handles mixed LF and CRLF separators', () => {
      expect(parseCsv('a,b\r\n1,2\n3,4\r\n')).toEqual([
        ['a', 'b'],
        ['1', '2'],
        ['3', '4'],
      ]);
    });

    it('treats a lone CR as data — only CRLF and LF separate records', () => {
      expect(parseCsv('a\rb')).toEqual([['a\rb']]);
    });
  });

  describe('quoting', () => {
    it('parses a quoted field containing the delimiter', () => {
      expect(parseCsv('a,"b,c",d')).toEqual([['a', 'b,c', 'd']]);
    });

    it('unescapes "" inside quoted fields', () => {
      expect(parseCsv('"c""d",x')).toEqual([['c"d', 'x']]);
    });

    it('keeps an embedded LF inside quotes', () => {
      expect(parseCsv('"e\nf",x')).toEqual([['e\nf', 'x']]);
    });

    it('keeps an embedded CRLF inside quotes verbatim', () => {
      expect(parseCsv('"e\r\nf",x')).toEqual([['e\r\nf', 'x']]);
    });

    it('does not start a new record for a newline inside quotes', () => {
      expect(parseCsv('"a\nb"\n"c"')).toEqual([['a\nb'], ['c']]);
    });

    it('parses a field that is just "" as an empty string', () => {
      expect(parseCsv('""')).toEqual([['']]);
    });

    it('parses four quotes as a single literal quote', () => {
      expect(parseCsv('""""')).toEqual([['"']]);
    });

    it('treats a quote in the middle of an unquoted field as literal data', () => {
      expect(parseCsv('a"b')).toEqual([['a"b']]);
    });

    it('treats a quote after a leading space as literal data (it must open the field)', () => {
      expect(parseCsv('a, "b"')).toEqual([['a', ' "b"']]);
    });
  });

  describe('delimiters', () => {
    it('supports a custom ";" delimiter', () => {
      expect(parseCsv('a;b\n1;2', ';')).toEqual([
        ['a', 'b'],
        ['1', '2'],
      ]);
    });

    it('supports a tab delimiter', () => {
      expect(parseCsv('a\tb\n1\t2', '\t')).toEqual([
        ['a', 'b'],
        ['1', '2'],
      ]);
    });

    it('treats the default delimiter as data when another delimiter is set', () => {
      expect(parseCsv('a,b;c', ';')).toEqual([['a,b', 'c']]);
    });

    it.each([
      ['an empty string', ''],
      ['a multi-character string', ';;'],
      ['a double quote', '"'],
      ['a CR', '\r'],
      ['an LF', '\n'],
    ])(
      'throws NODE_CONFIG_INVALID when called directly with %s as the delimiter',
      (_label, delimiter) => {
        expect.assertions(3);
        try {
          parseCsv('a,b', delimiter);
        } catch (err) {
          expect(isCogniPipeError(err)).toBe(true);
          if (isCogniPipeError(err)) {
            expect(err.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
            expect(err.message).toContain('exactly one character');
          }
        }
      },
    );
  });

  describe('errors', () => {
    it('throws STEP_EXECUTION_FAILED for an unterminated quote, naming row 1', () => {
      expect.assertions(4);
      try {
        parseCsv('"abc');
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        if (isCogniPipeError(err)) {
          expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect(err.message).toContain('unterminated quoted field');
          expect(err.message).toContain('row 1');
        }
      }
    });

    it('names the right row when the unterminated quote is on a later record', () => {
      expect.assertions(3);
      try {
        parseCsv('a,b\n"c,d');
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        if (isCogniPipeError(err)) {
          expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect(err.message).toContain('row 2');
        }
      }
    });

    it('treats a quoted field whose closing quote was the trailing newline as unterminated', () => {
      expect.assertions(2);
      try {
        parseCsv('"abc\n');
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        if (isCogniPipeError(err)) {
          expect(err.message).toContain('unterminated quoted field');
        }
      }
    });

    it('throws STEP_EXECUTION_FAILED for text after a closing quote, naming the row', () => {
      expect.assertions(4);
      try {
        parseCsv('a\n"b"x');
      } catch (err) {
        expect(isCogniPipeError(err)).toBe(true);
        if (isCogniPipeError(err)) {
          expect(err.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
          expect(err.message).toContain('after a closing quote');
          expect(err.message).toContain('row 2');
        }
      }
    });
  });

  describe('performance', () => {
    /** 60 000 records plus a header — just over 1 MB. */
    const largeCsv = 'id,name,value\n' + '12345,abcdefgh,98.6\n'.repeat(60_000);

    it('parses a 1 MB CSV within a 1 s CPU budget (single-pass)', () => {
      expect(largeCsv.length).toBeGreaterThan(1_000_000);

      expect(parseCsv(largeCsv)).toHaveLength(60_001);
      expect(fastestCpuMs(3, () => parseCsv(largeCsv))).toBeLessThan(1000);
    });

    it('parses a 1 MB single quoted field within a 1 s CPU budget', () => {
      const csv = `"${'x'.repeat(1_000_000)}"`;

      expect(parseCsv(csv)[0]?.[0]).toHaveLength(1_000_000);
      expect(fastestCpuMs(3, () => parseCsv(csv))).toBeLessThan(1000);
    });

    it('scales linearly with input size, not quadratically', () => {
      // An 8x smaller slice of the same fixture, so every row has an identical
      // shape and the two timings differ only in how many rows there are.
      const lines = largeCsv.split('\n');
      const smallCsv = lines.slice(0, Math.ceil(lines.length / 8)).join('\n');

      const smallMs = fastestCpuMs(5, () => parseCsv(smallCsv));
      const largeMs = fastestCpuMs(5, () => parseCsv(largeCsv));

      // Linear work grows ~8x for 8x the input; a re-scan per field grows ~64x.
      // 24 sits well clear of both, and any residual machine-load factor
      // multiplies numerator and denominator alike, so it cancels here even
      // though it cannot cancel in an absolute budget. The floor keeps a very
      // fast small run from dividing by a sub-millisecond figure.
      expect(largeMs / Math.max(smallMs, 1)).toBeLessThan(24);
    });
  });
});
