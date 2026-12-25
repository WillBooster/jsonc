import { describe, expect, test } from 'vitest';

import type { JsoncDocument } from '../../src/index.js';
import { parseDocument } from '../../src/index.js';

const CONFIG = `// Header
{
  // Comment of the object

  // Why strict
  "strict": true, // same line
  "lib": [
    "dom", // needed by a
    /* b */ "es2023"
  ],

  // Rules

  "rules": { "a": 1 }
  // "disabled": true
}
`;

describe('reading', () => {
  const document = parseDocument('{"a":{"b":[1,{"c":null}]},"a.b":2,"d":1,"d":3}');

  test('finds values by path', () => {
    expect(document.get('a.b')).toBe(2);
    expect(document.get('d')).toBe(3);
    expect(document.getIn(['a', 'b', 1])).toEqual(JSON.parse('{"c":null}'));
    expect(document.hasIn(['a', 'b', 1, 'c'])).toBe(true);
    expect(document.has('toString')).toBe(false);
  });

  test.each([[['a', 'b', 2]], [['a', 'b', '0']], [['a', 'b', 'length']], [['a', 0]], [['d', 'e']]])(
    'finds nothing at %j',
    (path) => {
      expect(document.hasIn(path)).toBe(false);
      expect(document.getIn(path)).toBeUndefined();
      expect(document.deleteIn(path)).toBe(false);
    }
  );

  test('returns values whose changes do not reach the document', () => {
    (document.get('a') as { b: unknown[] }).b.push(2);
    expect(document.getIn(['a', 'b'])).toHaveLength(2);
  });
});

test.each<[string, string, (document: JsoncDocument) => void, string]>([
  ['replaces a value', CONFIG, (d) => d.set('strict', false), CONFIG.replace('true', 'false')],
  [
    'appends a property behind the comment of the last one',
    '{\n  "a": 1 // a\n  // end\n}',
    (d) => d.set('b', { c: [] }),
    '{\n  "a": 1, // a\n  "b": {\n    "c": []\n  }\n  // end\n}',
  ],
  [
    'prepends a property below the comments of the object',
    CONFIG,
    (d) => d.setIn([], { $schema: 's', ...(d.toJS() as object) }),
    CONFIG.replace('  // Why', '  "$schema": "s",\n  // Why'),
  ],
  [
    'grows an array without moving comments',
    CONFIG,
    (d) => d.set('lib', ['first', 'dom', 'middle', 'es2023', 'last']),
    CONFIG.replace('"dom", // needed by a\n', '"first",\n    "dom", // needed by a\n    "middle",\n').replace(
      '"es2023"',
      '"es2023",\n    "last"'
    ),
  ],
  [
    'deletes an element with its comments',
    CONFIG,
    (d) => d.deleteIn(['lib', 0]),
    CONFIG.replace('    "dom", // needed by a\n', ''),
  ],
  [
    'deletes a property but not detached comments',
    CONFIG,
    (d) => d.delete('strict'),
    CONFIG.replace('  // Why strict\n  "strict": true, // same line\n', ''),
  ],
  [
    'keeps the comment above the last property if a blank line separates it',
    CONFIG,
    (d) => d.delete('rules'),
    CONFIG.replace('],\n\n  // Rules\n\n  "rules": { "a": 1 }', ']\n\n  // Rules'),
  ],
  [
    'follows the style within a line',
    CONFIG,
    (d) => d.setIn(['rules', 'b'], [1, 2]),
    CONFIG.replace('1 }', '1, "b": [1, 2] }'),
  ],
  ['follows minified text', '{"a":[1]}', (d) => d.setIn(['b', 'c'], [1, { d: 2 }]), '{"a":[1],"b":{"c":[1,{"d":2}]}}'],
  ['writes within one line', '{ "a": [1] }', (d) => d.set('b', { c: [1, 2] }), '{ "a": [1], "b": { "c": [1, 2] } }'],
  [
    'uses tabs and CRLF',
    '{\r\n\t"a": 1\r\n}',
    (d) => d.set('b', [1]),
    '{\r\n\t"a": 1,\r\n\t"b": [\r\n\t\t1\r\n\t]\r\n}',
  ],
  ['keeps a trailing comma', '[\n  1, // a\n]', (d) => d.set(1, 2), '[\n  1, // a\n  2,\n]'],
  ['keeps the absence of a trailing comma', '[\n  1, // a\n  2\n]', (d) => d.delete(1), '[\n  1 // a\n]'],
  ['keeps a comment before the comma', '[1 /* a */]', (d) => d.set(1, 2), '[1 /* a */, 2]'],
  ['breaks the line after a line comment', '[1, // a\n2]', (d) => d.delete(1), '[1 // a\n]'],
  ['deletes the first element in a line', '[1, 2]', (d) => d.delete(0), '[2]'],
  ['empties an object', '{\n  // a\n  "a": 1\n}\n', (d) => d.delete('a'), '{}\n'],
  [
    'follows the indentation of an object below an empty line',
    '\n  {}',
    (d) => d.set('a', 1),
    '\n  {\n    "a": 1\n  }',
  ],
  ['fills an empty object', '{}\n', (d) => d.set('a', 1), '{\n  "a": 1\n}\n'],
  [
    'fills an object that holds only comments below them',
    '{\n  // a\n}',
    (d) => d.set('a', 1),
    '{\n  // a\n\n  "a": 1\n}',
  ],
  [
    'fills a file that holds only comments below them',
    '\uFEFF// a\n',
    (d) => d.set('a', 1),
    '\uFEFF// a\n{\n  "a": 1\n}\n',
  ],
  ['fills an empty file', '', (d) => d.set('a', 1), '{\n  "a": 1\n}'],
  [
    'keeps comments within a value that changes elsewhere',
    '{\n  "a": [\n    { "b": 1 /* b */, "c": 2 }\n  ]\n}',
    (d) => d.set('a', [{ b: 1, c: 3 }]),
    '{\n  "a": [\n    { "b": 1 /* b */, "c": 3 }\n  ]\n}',
  ],
  [
    'keeps the line of a detached comment when the next element moves up',
    '[1,\n  // group\n\n  2, 3]',
    (d) => [1, 1].map((index) => d.delete(index)),
    '[1\n  // group\n]',
  ],
  [
    'keeps the comment of an empty container apart from new entries',
    '{"a":[/* a */]}',
    (d) => {
      d.setIn(['a', 0], 1);
      d.deleteIn(['a', 0]);
    },
    '{"a":[/* a */\n]}',
  ],
  [
    'tells null from a too large number',
    '[1e400, // a\nnull, // b\n2]',
    (d) => d.setIn([], JSON.parse('[null,2]')),
    '[\nnull, // b\n2]',
  ],
  [
    'keeps elements behind a deleted run of equal ones',
    `[\n${'  1,\n'.repeat(9)}  "a", // a\n  1, // b\n  3\n]`,
    (d) => d.setIn([], ['a', 1, 4, 5]),
    '[\n  "a", // a\n  1, // b\n  4,\n  5\n]',
  ],
  [
    'moves comments along with reordered elements',
    '[\n  "b", // b\n  // c\n  "c",\n  /* a */ "a"\n]',
    (d) => d.setIn([], ['a', 'b', 'c']),
    '[\n  /* a */ "a",\n  "b", // b\n  // c\n  "c"\n]',
  ],
  [
    'keeps comments within the only element that changes',
    '[\n  { "n": "a", /* a */ "v": 1 },\n  { "n": "b", /* b */ "v": 2 }\n]',
    (d) =>
      d.setIn(
        [],
        [
          { n: 'a', v: 3 },
          { n: 'b', v: 2 },
        ]
      ),
    '[\n  { "n": "a", /* a */ "v": 3 },\n  { "n": "b", /* b */ "v": 2 }\n]',
  ],
  [
    'keeps the line of the second element when it becomes the first',
    '["a",\n  "b",\n  "c"\n]',
    (d) => d.delete(0),
    '[\n  "b",\n  "c"\n]',
  ],
  [
    'keeps the lines of grouped elements',
    '[\n  1,\n  2, 3,\n  4, 5\n]',
    (d) => d.setIn([], [1, 3, 5]),
    '[\n  1,\n  3,\n  5\n]',
  ],
  [
    'follows the indentation of elements instead of their comments',
    '[\n  1,\n// a\n  /* a\n a */ 2, 3\n]',
    (d) => {
      d.set(2, 4);
      d.setIn([], [1, 5, 2, 4]);
      d.delete(2);
    },
    '[\n  1,\n  5,\n  4\n]',
  ],
  [
    'does not give comments to other elements when several are replaced',
    '[\n  "a", // a\n  "b", // b\n  "c" // c\n]',
    (d) => d.setIn([], ['d', 'e', 'c']),
    '[\n  "d",\n  "e",\n  "c" // c\n]',
  ],
  [
    'keeps comments between a deleted element and its comma in a later line',
    '[\n  0 // 0\n\n  // Group\n\n  , 1 // 1\n  // 2\n  , 2, 3\n  // End\n  ,]',
    (d) => {
      d.delete(3);
      d.delete(1);
      d.delete(0);
    },
    '[\n\n  // Group\n\n  // 2\n  2,\n  // End\n]',
  ],
  ['deletes the line of a leading comma', '[\n  1\n  , 2\n  , 3\n]', (d) => d.delete(2), '[\n  1\n  , 2\n]'],
  ['ignores spaces at the end of lines', '[\n  1, \n  2 \n]', (d) => d.set(2, 3), '[\n  1, \n  2, \n  3\n]'],
  [
    'keeps a detached comment above the property that replaces the one below it',
    '{\n  "a": 1,\n\n  // Group\n\n  "b": 2,\n  "c": 3\n}',
    (d) => d.setIn([], { a: 1, d: 2, c: 3 }),
    '{\n  "a": 1,\n\n  // Group\n\n  "d": 2,\n  "c": 3\n}',
  ],
  ['changes the last one of duplicate keys', '{"a":1,"a":2}', (d) => d.set('a', 3), '{"a":1,"a":3}'],
  [
    'follows the spacing of compact values between commented and wrapped ones',
    '[\n  [\n    1,\n    2,3],\n  /* b */ {"a":\n    1,"b":2}\n]',
    (d) => d.setIn([1, 'c'], 3),
    '[\n  [\n    1,\n    2,3],\n  /* b */ {"a":\n    1,"b":2,"c":3}\n]',
  ],
  [
    'follows the indentation of commented properties',
    '{\n\t/* a/* */ "a": 1\n}',
    (d) => d.set('b', { c: 2 }),
    '{\n\t/* a/* */ "a": 1,\n\t"b": {\n\t\t"c": 2\n\t}\n}',
  ],
  ['deletes all duplicate keys', '{"a":1,"b":0,"a":2}', (d) => d.delete('a'), '{"b":0}'],
  [
    'sets inherited names as own keys',
    '{}',
    (d) => d.setIn(['__proto__', 'a'], 1),
    '{\n  "__proto__": {\n    "a": 1\n  }\n}',
  ],
  [
    'ignores the notation of equal numbers and the order of keys',
    '{"a": 1.0, "b": [1e400, 2]}',
    (d) => {
      d.set('a', 1);
      d.setIn(['b', 1], 2);
      d.setIn([], {
        b: undefined,
        a: 1,
        ...JSON.parse('{"b":[null,2],"a":1}'),
      });
    },
    '{"a": 1.0, "b": [null, 2]}',
  ],
])('%s', (_, text, edit, expected) => {
  const document = parseDocument(text);
  edit(document);
  expect(String(document)).toBe(expected);
});

test.each<[string, string, (document: JsoncDocument) => void, new (message?: string) => Error]>([
  ['undefined', '{}', (d) => d.set('a', undefined), TypeError],
  ['NaN', '{}', (d) => d.set('a', [Number.NaN]), TypeError],
  ['a key of an array', '[]', (d) => d.set('a', 1), TypeError],
  ['an index of an object', '{}', (d) => d.set(0, 1), TypeError],
  ['a path through null', '{"a":null}', (d) => d.setIn(['a', 'b'], 1), TypeError],
  ['an index beyond the end', '[1]', (d) => d.set(2, 1), RangeError],
  ['an index beyond the end of a created array', '{}', (d) => d.setIn(['a', 1], 1), RangeError],
  ['a too deep value', '[]', (d) => d.set(0, JSON.parse('['.repeat(1000) + ']'.repeat(1000))), RangeError],
  ['deletion of the root', '[]', (d) => d.deleteIn([]), TypeError],
])('rejects %s and leaves the document as it is', (_, text, edit, errorClass) => {
  const document = parseDocument(text);
  expect(() => edit(document)).toThrow(errorClass);
  expect(String(document)).toBe(text);
});

test('finds keys however they are written', () => {
  const document = parseDocument(String.raw`{"\u0061":1,"b\"":2,"c":3,"\\":4,"d":5}`);
  const keys = ['a', 'b"', 'c', '\\', 'd'];
  expect(keys.map((key) => document.get(key))).toEqual([1, 2, 3, 4, 5]);
  for (const key of ['c":3,"d', 'b', String.raw`\\`, String.raw`b\"`]) expect(document.has(key)).toBe(false);
});

test('tells documents without a value', () => {
  expect(parseDocument('\uFEFF /* a */ // b').toJS()).toBeUndefined();
  expect(parseDocument('null').toJS()).toBeNull();
});

test('lists comments of the document and of a value', () => {
  const document = parseDocument('\uFEFF // a\n{ /* b */\n  "c": ["//" /* c */],\n\t/* d */\r\n}');
  expect(document.getComments().map(({ isFullLine, text }) => [text, isFullLine])).toEqual([
    ['// a', true],
    ['/* b */', false],
    ['/* c */', false],
    ['/* d */', true],
  ]);
  expect(document.getComments(['c'])).toEqual([{ text: '/* c */', offset: 30, isFullLine: false }]);
  expect(document.getComments(['d'])).toEqual([]);
  document.set('c', 1);
  expect(document.getComments().map(({ text }) => text)).toEqual(['// a', '/* b */', '/* d */']);
});
