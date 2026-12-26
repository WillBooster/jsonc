import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import type { ParseOptions } from '../../src/index.js';
import { JsoncParseError, parse, parseDocument, visit } from '../../src/index.js';

const SUITE_DIR_PATH = path.resolve(import.meta.dirname, '../fixtures/json-test-suite');
/** Files of JSONTestSuite that are not valid JSON but valid JSONC once decoded. */
const JSONC_FILE_NAMES = new Set([
  'n_array_extra_comma.json',
  'n_array_number_and_comma.json',
  'n_object_lone_continuation_byte_in_key_and_trailing_comma.json',
  'n_object_trailing_comma.json',
  'n_object_trailing_comment.json',
  'n_object_trailing_comment_slash_open.json',
  'n_structure_object_with_comment.json',
]);

describe('JSONTestSuite', () => {
  test.each(listSuiteFiles('test_parsing'))('%s', (_, filePath) => {
    const text = fs.readFileSync(filePath, 'utf8');
    const fileName = path.basename(filePath);
    if (JSONC_FILE_NAMES.has(fileName)) {
      expect(() => parse(text)).not.toThrow();
      return;
    }
    let expected: unknown;
    try {
      expected = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      expect(() => parse(text)).toThrow(JsoncParseError);
      return;
    }
    expect(parse(text)).toEqual(expected);
  });

  test.each(listSuiteFiles('test_transform'))('%s', (_, filePath) => {
    const text = fs.readFileSync(filePath, 'utf8');
    expect(parse(text)).toEqual(JSON.parse(text));
  });
});

test.each<[string, string, unknown]>([
  ['comments everywhere', '/**/{//\n"a"/*:*/:/*,*/1//}\r,/***/"b":[/*]*/]}//', { a: 1, b: [] }],
  ['comment delimiters in strings', '["//", "/*", "*/"]', ['//', '/*', '*/']],
  ['trailing commas', '{"a":[1,],}', { a: [1] }],
  ['a byte order mark', '\uFEFF{"a":1}', { a: 1 }],
  ['the last one of duplicate keys', '{"a":1,"b":2,"a":3}', { a: 3, b: 2 }],
])('accepts %s', (_, text, expected) => {
  expect(parse(text)).toEqual(expected);
});

test.each<[string, string, [offset: number, line: number, column: number], ParseOptions?]>([
  ['no value', '// a\n', [5, 2, 1]],
  ['a second value after CR and CRLF', '1\r\r\n 2', [5, 3, 2]],
  ['a byte order mark, which does not count as a column', '\uFEFFa', [1, 1, 1]],
  ['a missing comma', '[1\n2]', [3, 2, 1]],
  ['a comma without a value', '[,]', [1, 1, 2]],
  ['two commas', '[1,,]', [3, 1, 4]],
  ['an unterminated array', '[1', [2, 1, 3]],
  ['an unterminated string', '["a]', [1, 1, 2]],
  ['a line break in a string', '["a\n"]', [3, 1, 4]],
  ['an invalid escape sequence', String.raw`["a\x"]`, [3, 1, 4]],
  ['an unterminated comment', '1 /* *', [2, 1, 3]],
  ['a lone slash', '1 / 2', [2, 1, 3]],
  ['a single-quoted string', "['a']", [1, 1, 2]],
  ['an unquoted key', '{a:1}', [1, 1, 2]],
  ['a trailing comma if disallowed', '{"a":[1,]}', [7, 1, 8], { allowTrailingComma: false }],
  ['a duplicate key if disallowed', String.raw`[{"a":1,"\u0061":2}]`, [8, 1, 9], { uniqueKeys: true }],
])('rejects %s', (_, text, [offset, line, column], options) => {
  for (const read of [parse, parseDocument]) {
    // A document may hold only comments.
    if (read === parseDocument && text === '// a\n') continue;
    expect(() => read(text, options)).toThrow(
      expect.objectContaining({ name: 'JsoncParseError', offset, line, column })
    );
  }
});

test('keeps keys that objects inherit as own properties', () => {
  const text = '{"__proto__":{"a":1},"constructor":2}';
  const value = parse(text) as object;
  expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  expect(JSON.stringify(value)).toBe(text);
});

test.each([
  ['arrays', '[', ']'],
  ['objects', '{"a":', '}'],
])('limits the depth of %s', (_, opening, closing) => {
  const nest = (depth: number): string => opening.repeat(depth) + (opening === '[' ? '' : '1') + closing.repeat(depth);
  expect(JSON.stringify(parse(nest(1000)))).toBe(nest(1000));
  expect(() => parse(nest(1001))).toThrow(expect.objectContaining({ offset: 1000 * opening.length }));
  expect(() => parse(opening.repeat(100_000))).toThrow(JsoncParseError);
});

function listSuiteFiles(dirName: string): [string, string][] {
  const dirPath = path.join(SUITE_DIR_PATH, dirName);
  return fs.readdirSync(dirPath).map((fileName) => [fileName, path.join(dirPath, fileName)]);
}

test('visit reports each occurrence before a syntax error, including duplicate and escaped keys', () => {
  const events: unknown[] = [];
  const text = String.raw`{"a":1,"\u0061":[/* note */"x",],"pending"`;
  expect(() =>
    visit(text, {
      onBegin: (kind, path, offset) => events.push([kind, [...path], text[offset]]),
      onKey: (key, path, offset, end) => events.push([key, [...path], text.slice(offset, end)]),
      onValue: (value, path, offset, end) => events.push([value, [...path], text.slice(offset, end)]),
      onEnd: (kind, path, end) => events.push([kind, [...path], text[end - 1]]),
    })
  ).toThrow(JsoncParseError);
  expect(events).toEqual([
    ['object', [], '{'],
    ['a', ['a'], '"a"'],
    [1, ['a'], '1'],
    ['a', ['a'], String.raw`"\u0061"`],
    ['array', ['a'], '['],
    ['x', ['a', 0], '"x"'],
    ['array', ['a'], ']'],
    ['pending', ['pending'], '"pending"'],
  ]);
});

test('visit does not publish a partial number or literal before reporting the error', () => {
  for (const text of ['[10,2e', '[10,02]', '[10,truee]']) {
    const seen: unknown[] = [];
    expect(() => visit(text, { onValue: (value) => seen.push(value) })).toThrow(JsoncParseError);
    expect(seen).toEqual([10]);
  }
});
