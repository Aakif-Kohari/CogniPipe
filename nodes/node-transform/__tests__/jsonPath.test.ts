/**
 * @module jsonPath.test
 *
 * The in-house JSONPath engine against the RFC 9535 §1.5 bookstore example, plus filter
 * semantics, syntax errors, prototype safety and limits. Everything is in-memory.
 */

import { TransformNode } from '../src/index';
import { queryJsonPath } from '../src/jsonPath';
import { COGNIPIPE_ERROR_CODES, isCogniPipeError } from '@cognipipe/core';
import type { IExecutionContext } from '@cognipipe/types';

const emptyCtx: IExecutionContext = {
  get: () => undefined,
  set: () => emptyCtx,
  has: () => false,
  interpolate: template => template,
  toJSON: () => ({}),
};

const books = [
  { category: 'reference', author: 'Nigel Rees', title: 'Sayings of the Century', price: 8.95 },
  { category: 'fiction', author: 'Evelyn Waugh', title: 'Sword of Honour', price: 12.99 },
  {
    category: 'fiction',
    author: 'Herman Melville',
    title: 'Moby Dick',
    isbn: '0-553-21311-3',
    price: 8.99,
  },
  {
    category: 'fiction',
    author: 'J. R. R. Tolkien',
    title: 'The Lord of the Rings',
    isbn: '0-395-19395-8',
    price: 22.99,
  },
];
const bicycle = { color: 'red', price: 399 };
const store = { book: books, bicycle };
const doc = { store };
const [b0, b1, b2, b3] = books;
const authors = books.map(book => book.author);

function thrownBy(run: () => unknown): { code: string; message: string } {
  try {
    run();
  } catch (err) {
    if (isCogniPipeError(err)) {
      return { code: err.code, message: err.message };
    }
  }
  throw new Error('expected a CogniPipeError');
}

describe('RFC 9535 §1.5 examples', () => {
  it.each<[string, unknown[]]>([
    ['$.store.book[*].author', authors],
    ['$..author', authors],
    ['$.store.*', [books, bicycle]],
    ['$.store..price', [8.95, 12.99, 8.99, 22.99, 399]],
    ['$..book[2]', [b2]],
    ['$..book[2].author', ['Herman Melville']],
    ['$..book[2].publisher', []],
    ['$..book[-1]', [b3]],
    ['$..book[0,1]', [b0, b1]],
    ['$..book[:2]', [b0, b1]],
    ['$..book[?@.isbn]', [b2, b3]],
    ['$..book[?@.price<10]', [b0, b2]],
  ])('%s', (path, expected) => {
    expect(queryJsonPath(doc, path)).toEqual(expected);
  });

  it('$..* returns all 27 descendants', () => {
    expect(queryJsonPath(doc, '$..*')).toHaveLength(27);
  });

  it('$ returns the whole document', () => {
    expect(queryJsonPath(doc, '$')).toEqual([doc]);
  });
});

describe('selectors', () => {
  it.each<[string, unknown[]]>([
    ["$['store']['bicycle'][\"color\"]", ['red']],
    ["$.store['bicycle','book']", [bicycle, books]],
    ['$.store.book[1:3]', [b1, b2]],
    ['$.store.book[-2:]', [b2, b3]],
    ['$.store.book[::2]', [b0, b2]],
    ['$.store.book[::-1]', [b3, b2, b1, b0]],
    ['$.store.book[3:0:-2]', [b3, b1]],
    ['$.store.book[::0]', []],
    ['$.store.book[0,0]', [b0, b0]],
    ['$.store.book[ 0 , 1 ]', [b0, b1]],
    ["$ .store ['bicycle'] .color", ['red']],
    ['$..[0]', [b0]],
    ['$..["color"]', ['red']],
    ['$.store.book[99]', []],
    ['$.store.book[-99]', []],
    ['$.store.nope', []],
    ['$.store.book.title', []],
    ['$.store.bicycle[0]', []],
    ['$.store.bicycle[0:1]', []],
    ['$.store.bicycle.color.*', []],
  ])('%s', (path, expected) => {
    expect(queryJsonPath(doc, path)).toEqual(expected);
  });

  it('decodes name escapes', () => {
    const names = { "a'b": 1, 'c"d': 2, 'e\\f': 3, 'g\nh': 4, key: 5, '': 6 };
    expect(queryJsonPath(names, "$['a\\'b']")).toEqual([1]);
    expect(queryJsonPath(names, '$["c\\"d"]')).toEqual([2]);
    expect(queryJsonPath(names, "$['e\\\\f']")).toEqual([3]);
    expect(queryJsonPath(names, "$['g\\nh']")).toEqual([4]);
    expect(queryJsonPath(names, "$['\\u006Bey']")).toEqual([5]);
    expect(queryJsonPath(names, "$['']")).toEqual([6]);
  });
});

describe('filters', () => {
  it.each<[string, unknown[]]>([
    ["$..book[?@.category == 'reference']", [b0]],
    ["$..book[?@.category != 'fiction']", [b0]],
    ['$..book[?@.price <= 8.95]', [b0]],
    ['$..book[?@.price > 12.99]', [b3]],
    ['$..book[?@.price >= 12.99]', [b1, b3]],
    ['$..book[?@.price < 1e1]', [b0, b2]],
    ['$..book[?@.price < 1E+1]', [b0, b2]],
    ['$..book[?@.price > 2000e-2]', [b3]],
    ["$..book[?@.author < 'F']", [b1]],
    ["$..book[?@.price < 10 && @.category == 'fiction']", [b2]],
    ['$..book[?@.price < 9 || @.price > 20]', [b0, b2, b3]],
    ['$..book[?!@.isbn]', [b0, b1]],
    ['$..book[?!(@.price < 20)]', [b3]],
    ["$..book[?(@.price < 10 || @.price > 20) && @.category == 'fiction']", [b2, b3]],
    ['$.store[?@.price]', [bicycle]],
    ['$..book[?@.price > 1000]', []],
  ])('%s', (path, expected) => {
    expect(queryJsonPath(doc, path)).toEqual(expected);
  });

  it('follows RFC comparison rules for missing and non-ordered values', () => {
    const rows = [{ a: null, b: null }, { a: true, b: true }, {}, { a: 1 }, { a: 'x', b: 1 }];
    expect(queryJsonPath(rows, '$[?@.a <= @.b]')).toEqual([rows[0], rows[1], rows[2]]);
    expect(queryJsonPath(rows, '$[?@.a >= @.b]')).toEqual([rows[0], rows[1], rows[2]]);
    expect(queryJsonPath(rows, '$[?@.a < @.b]')).toEqual([]);
    expect(queryJsonPath(rows, '$[?@.a == null]')).toEqual([rows[0]]);
    expect(queryJsonPath(rows, '$[?@.a == true]')).toEqual([rows[1]]);
    expect(queryJsonPath(rows, '$[?@.a == false]')).toEqual([]);
  });

  it('compares objects and arrays structurally', () => {
    const rows = [
      { a: { k: [1, 2] }, b: { k: [1, 2] } },
      { a: { k: [1, 2] }, b: { k: [2, 1] } },
      { a: [1], b: [1, 2] },
      { a: { x: 1 }, b: { y: 1 } },
    ];
    expect(queryJsonPath(rows, '$[?@.a == @.b]')).toEqual([rows[0]]);
  });

  it('orders strings by code point', () => {
    const rows = ['\u{1F600}', '\uFFFF', 'ab', 'a'];
    expect(queryJsonPath(rows, "$[?@ > '\\uFFFF']")).toEqual(['\u{1F600}']);
    expect(queryJsonPath(rows, "$[?@ < 'ab']")).toEqual(['a']);
  });

  it('filters over nested arrays', () => {
    const groups = [{ items: [{ price: 5 }] }, { items: [{ price: 15 }] }];
    expect(queryJsonPath({ groups }, '$.groups[?@.items[?@.price > 10]]')).toEqual([groups[1]]);
  });
});

describe('rejected syntax', () => {
  it.each<[string, string]>([
    ['$.a.length()', 'function extensions'],
    ["$..[?match(@.x,'y')]", 'function extensions'],
    ['$[?($.a)]', '$ sub-queries'],
    ['$.store.book[0', "expected ']'"],
    ['$.store.book0]', 'unexpected text'],
    ["$['abc", 'unterminated string'],
    ['$.a b', 'unexpected text'],
    ['$.a ', 'trailing blank space'],
    ['$. a', 'expected a member name'],
    ['$..', 'expected a member name'],
    ['$.#', 'unexpected character'],
    ['$[]', 'expected a name, index'],
    ['$[01]', 'leading zeros'],
    ['$[-0]', 'safe integers'],
    ['$[1.5]', 'safe integers'],
    ['$[-]', 'malformed number'],
    ["$['\\q']", 'invalid escape'],
    ["$['\\u12']", 'four hex digits'],
    ["$['\\u1", 'four hex digits'],
    ["$['\n']", 'control characters'],
    ['$[?@.a === 1]', 'unexpected character'],
    ['$[?1]', 'part of a comparison'],
    ['$[?@.* == 1]', 'can be compared'],
    ['$[?1 == @..a]', 'can be compared'],
    ['$[?foo == 1]', 'expected an @ path or a literal'],
    ['$[?(@.a]', "expected ')'"],
    ['', "must start with '$'"],
    ['a.b', "must start with '$'"],
    [' $', "must start with '$'"],
  ])('%j', (path, fragment) => {
    const error = thrownBy(() => queryJsonPath(doc, path));
    expect(error.code).toBe(COGNIPIPE_ERROR_CODES.NODE_CONFIG_INVALID);
    expect(error.message).toMatch(/at position \d+/);
    expect(error.message).toContain(fragment);
    expect(error.message).toContain('Supported:');
  });

  it('rejects a path of 1001 characters', () => {
    const path = `$.${'a'.repeat(999)}`;
    expect(path).toHaveLength(1001);
    expect(thrownBy(() => queryJsonPath(doc, path)).message).toContain('at position 1000');
  });
});

describe('node output', () => {
  const node = new TransformNode();
  const input = JSON.stringify(doc);

  it.each<[string, boolean, unknown, number]>([
    ['$..author', false, authors, 4],
    ['$..author', true, 'Nigel Rees', 4],
    ['$..nope', false, [], 0],
    ['$..nope', true, null, 0],
  ])('%s with first: %s', async (path, first, result, count) => {
    const out = await node.execute({ operation: 'jsonPath', path, first, input }, emptyCtx);
    expect(out).toEqual({ operation: 'jsonPath', result, count });
  });
});

describe('security and limits', () => {
  it('never reaches inherited members or pollutes Object.prototype', () => {
    for (const path of ['$.__proto__', '$.constructor', '$..prototype', '$.store.toString']) {
      expect(queryJsonPath(doc, path)).toEqual([]);
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('skips an own __proto__ key but reads an own constructor key as data', () => {
    const parsed: unknown = JSON.parse('{"__proto__":{"polluted":true},"constructor":5}');
    expect(queryJsonPath(parsed, "$['__proto__']")).toEqual([]);
    expect(queryJsonPath(parsed, '$..polluted')).toEqual([]);
    expect(queryJsonPath(parsed, '$.*')).toEqual([5]);
    expect(queryJsonPath(parsed, '$.constructor')).toEqual([5]);
  });

  const nested = (levels: number): unknown => {
    let value: unknown = 1;
    for (let i = 0; i < levels; i += 1) {
      value = { a: value };
    }
    return value;
  };

  it('stops recursive descent at the depth limit', () => {
    const error = thrownBy(() => queryJsonPath(nested(100), '$..*'));
    expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
    expect(error.message).toContain('depth limit of 64');
  });

  it('stops structural comparison at the depth limit', () => {
    const rows = [{ a: nested(100), b: nested(100) }];
    expect(thrownBy(() => queryJsonPath(rows, '$[?@.a == @.b]')).message).toContain('depth');
  });

  it('enforces the result limit', () => {
    const error = thrownBy(() => queryJsonPath(new Array(20_000).fill(0), '$[*]'));
    expect(error.code).toBe(COGNIPIPE_ERROR_CODES.STEP_EXECUTION_FAILED);
    expect(error.message).toContain('result count limit of 10000');
  });
});

describe('live values that JSON cannot express', () => {
  const holey = new Array<string>(3);
  holey[1] = 'x';

  it.each(['$[0]', '$[-1]'])('%s selects nothing at a hole', path => {
    expect(queryJsonPath(holey, path)).toEqual([]);
  });

  it.each(['$[*]', '$[:]', '$[::-1]', '$..*', "$[?@ == 'x']"])('%s skips holes', path => {
    expect(queryJsonPath(holey, path)).toEqual(['x']);
  });

  it('never reads an inherited array element', () => {
    Object.defineProperty(Array.prototype, '0', {
      value: 'inherited',
      writable: true,
      configurable: true,
    });
    try {
      for (const path of ['$[0]', '$[*]', '$[:]']) {
        expect(queryJsonPath(new Array(1), path)).toEqual([]);
      }
    } finally {
      Reflect.deleteProperty(Array.prototype, '0');
    }
  });

  it('ignores a named property on an array', () => {
    const named = Object.assign(['a'], { extra: 'b' });
    expect(queryJsonPath(named, '$[*]')).toEqual(['a']);
  });

  it('treats an undefined member as absent', () => {
    expect(queryJsonPath({ a: undefined }, '$.a')).toEqual([]);
    expect(queryJsonPath([{ a: undefined }], '$[?@.a]')).toEqual([]);
  });

  it.each(['$[?@.a == @.b]', '$[?@.b == @.a]'])('compares holes the same way round: %s', path => {
    expect(queryJsonPath([{ a: new Array(1), b: [1] }], path)).toEqual([]);
    expect(queryJsonPath([{ a: new Array(1), b: new Array(1) }], path)).toHaveLength(1);
    expect(queryJsonPath([{ a: [1], b: [1, 2] }], path)).toEqual([]);
  });

  it('does not call two different dates equal', () => {
    const day = new Date(0);
    expect(queryJsonPath([{ a: day, b: new Date(1) }], '$[?@.a == @.b]')).toEqual([]);
    expect(queryJsonPath([{ a: day, b: day }], '$[?@.a == @.b]')).toHaveLength(1);
  });

  it('compares objects with no prototype by their members', () => {
    const bare = Object.assign(Object.create(null) as object, { k: 1 });
    expect(queryJsonPath([{ a: bare, b: { k: 1 } }], '$[?@.a == @.b]')).toHaveLength(1);
  });
});
