import { expect, test } from 'vitest';

import { parse, parseDocument, stringify } from '../../src/index.js';

const FORMATTED = `// License
/* second */
{ // options
  // Head of the object

  // Why strict
  "strict": true, // no any
  "lib": [
    "dom",
    /* node */ "es2023" /* last */
  ],
  /**
   * Block
   */
  "paths": { /* none */ },

  // --- section ---

  "exclude": [
    // nothing yet
  ],
  "nested": [
    { // first
      "a": 1
    }

    // removed: 2
  ]
  // tail
} // end

// foot`;

test('keeps comments in the usual places', () => {
  expect(stringify(parse(FORMATTED))).toBe(FORMATTED);
  expect(stringify(parseDocument(FORMATTED).toJS())).toBe(FORMATTED);
  const { nested } = parse(FORMATTED) as { nested: unknown };
  expect(stringify(nested)).toBe('[\n  { // first\n    "a": 1\n  }\n\n  // removed: 2\n]');
});

test.each<[string, string, string]>([
  ['between a key and its value', '{"a"/*1*/:/*2*/1,"b"://3\n2}', '{\n  /*1*/ /*2*/ "a": 1,\n  //3\n  "b": 2\n}'],
  ['around a colon', '{/*a*/"x"/*b*/:\r//c\r\n/*d*/1}', '{\n  /*a*/\n  /*b*/\n  //c\n  /*d*/ "x": 1\n}'],
  ['in empty containers', '[{//a\r},[/*b*/],{\r\n//c\r}]', '[\n  { //a\n  },\n  [ /*b*/ ],\n  {\n    //c\n  }\n]'],
  ['before a comma', '[1//1\n//2\n,2/*3*/,3]', '[\n  1, //1\n  //2\n  2, /*3*/\n  3\n]'],
  ['within a line', '[/*1*/1,/*2*/2,/*3*/]', '[\n  /*1*/ 1,\n  /*2*/ 2 /*3*/\n]'],
  ['on both sides of a comma', '[1//1\n,//2\n2]', '[\n  1, //1 //2\n  2\n]'],
  ['before a trailing comma', '[1\n//1,\n,\n//2,\n]', '[\n  1\n  //1,\n  //2,\n]'],
  ['of several lines', '\t{\r\n\t  /*\r\n\t   * 1\r\n\r\n\t   */\r\n\t"a":1}', '{\n  /*\n   * 1\n\n   */\n  "a": 1\n}'],
  [
    'of mixed duplicates',
    '{"a"/*1*/:0,"a"/*2*/:1,"\\u0061"/*3*/://4\n2}',
    '{\n  /*1*/\n  /*2*/\n  /*3*/\n  //4\n  "a": 2\n}',
  ],
  ['of duplicate keys', '{\n//1\n"a":[1],//2\n"b":2,\n//3\n"a":{}}', '{\n  //1\n  //3\n  "a": {}, //2\n  "b": 2\n}'],
])('moves comments %s to the nearest usual place', (_, text, expected) => {
  expect(stringify(parse(text))).toBe(expected);
  expect(stringify(parse(expected))).toBe(expected);
});

test('drops comments inside a value that a duplicate key overrides', () => {
  const text = '{"a":[1/*1*/],"a":[2],/*2*/"b":[{/*3*/}]}';
  expect(stringify(parse(text))).toBe('{\n  "a": [\n    2\n  ],\n  /*2*/ "b": [\n    { /*3*/ }\n  ]\n}');
});

test('resolves escaped duplicate keys at each depth while keeping property comments', () => {
  const text = String.raw`{"a"/*1*/:{"x":[/*lost*/]},"b":[/*b*/],"\u0061"/*2*/:{"x":[/*gone*/],"\u0078":[],"y":[/*y*/]}}`;
  const expected = `{
  /*1*/ /*2*/ "a": {
    "x": [],
    "y": [ /*y*/ ]
  },
  "b": [ /*b*/ ]
}`;
  expect(stringify(parse(text))).toBe(expected);
  expect(stringify(parseDocument(text).toJS())).toBe(expected);
  expect(stringify(parse(expected))).toBe(expected);
});

test('tracks unique elements across repeated writes and drops ambiguous comments', () => {
  const values = parse('[/*a*/1,/*b*/2,/*c*/{},3]') as unknown[];
  values.reverse();
  const expected = '[\n  3,\n  /*c*/ {},\n  /*b*/ 2,\n  /*a*/ 1\n]';
  expect(stringify(values)).toBe(expected);
  values.push(2, 2, values[1]);
  expect(stringify(values)).toBe('[\n  3,\n  {},\n  2,\n  /*a*/ 1,\n  2,\n  2,\n  {}\n]');
  values.length = 4;
  expect(stringify(values)).toBe(expected);
});

test('matches comments to the array elements read during serialization', () => {
  const values = parse('[/*a*/1,{},/*b*/2,/*c*/3]') as unknown[];
  values[1] = {
    toJSON() {
      values[0] = 4;
      values[2] = 3;
      values[3] = 5;
      return 0;
    },
  };
  expect(stringify(values)).toBe('[\n  /*a*/ 1,\n  0,\n  /*c*/ 3,\n  5\n]');
  expect(stringify(values)).toBe('[\n  4,\n  0,\n  /*c*/ 3,\n  5\n]');
});

test('keeps comments when objects change in place', () => {
  const value = parse(FORMATTED) as Record<string, unknown>;
  delete value.strict;
  delete value.exclude;
  value.lib = ['dom'];
  value.added = undefined;
  value.new = 1;
  expect(stringify(value, { indent: '\t' })).toBe(`// License
/* second */
{ // options
	// Head of the object

	"lib": [
		"dom"
	],
	/**
	 * Block
	 */
	"paths": { /* none */ },
	"nested": [
		{ // first
			"a": 1
		}

		// removed: 2
	],
	"new": 1
	// tail
} // end

// foot`);
});

// Once an array has changed, nothing tells which of its equal elements the comments belong to.
test.each<[string, (elements: unknown[]) => void, string]>([
  ['unchanged', () => {}, '1, // a\n1, // b\n{} // c'],
  ['appended', (elements) => elements.push(3), '1,\n1,\n{}, // c\n3'],
  ['moved', (elements) => elements.unshift(elements.pop()), '{}, // c\n1,\n1'],
  ['deleted', (elements) => elements.shift(), '1,\n{} // c'],
  ['replaced', (elements) => (elements[2] = {}), '1,\n1,\n{}'],
])('never gives comments to other elements when they are %s', (_, change, expected) => {
  const elements = parse('[\n1, // a\n1, // b\n{} // c\n]') as unknown[];
  change(elements);
  expect(stringify(elements)).toBe(`[\n${expected}\n]`.replaceAll(/\n(?!\])/g, '\n  '));
});

test('keeps comments with a blank line below them only at the top without the entry below', () => {
  const text = '[\n  // Head\n\n  "a",\n\n  // Section\n\n  "b"\n]';
  const elements = parse(text) as unknown[];
  elements.unshift('new');
  expect(stringify(elements)).toBe(text.replace('"a"', '"new",\n  "a"'));
  elements.splice(0, 3, 'c');
  expect(stringify(elements)).toBe('[\n  // Head\n\n  "c"\n]');

  const emptyArray = parse('[\n  // Head\n]') as unknown[];
  emptyArray.push(1);
  expect(stringify(emptyArray)).toBe('[\n  // Head\n\n  1\n]');
});

test('writes values without comments as JSON.stringify does', () => {
  const value = {
    'a"': [undefined, () => 1, new Date(0), '\n\uD800', [], {}],
    skipped: undefined,
    nested: { toJSON: (key: string) => [-0, 1e21, key, { toJSON: (index: string) => index }] },
    callable: Object.assign(() => 1, { toJSON: (key: string) => new Object(key) }),
    omitted: { toJSON: () => Object.assign(() => 1, { toJSON: () => 1 }) },
    own: {
      a: 1,
      toJSON() {
        return this;
      },
    },
  };
  expect(stringify(value)).toBe(JSON.stringify(value, undefined, 2));
  expect(stringify(value, { indent: 4 })).toBe(JSON.stringify(value, undefined, 4));
  const commented = parse('[//\n]') as unknown[];
  commented.push(value);
  expect(stringify(commented)).toBe(JSON.stringify([value], undefined, 2).replace('[', '[ //'));
});

test('throws on what JSON cannot hold', () => {
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  for (const value of [undefined, () => 1, 1n, [Number.NaN], { a: Infinity }, { toJSON: () => Number.NaN }]) {
    expect(() => stringify(value)).toThrow(TypeError);
  }
  expect(() => stringify(cyclic)).toThrow(RangeError);
  for (const indent of [0, 11, 1.5, '', '--', ' '.repeat(11)]) {
    expect(() => stringify([1], { indent })).toThrow(RangeError);
  }
});
