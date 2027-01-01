# @willbooster/jsonc

[![npm version](https://img.shields.io/npm/v/@willbooster/jsonc.svg)](https://www.npmjs.com/package/@willbooster/jsonc)
[![license](https://img.shields.io/npm/l/@willbooster/jsonc.svg)](https://www.npmjs.com/package/@willbooster/jsonc)
[![Test](https://github.com/WillBooster/jsonc/actions/workflows/test.yml/badge.svg)](https://github.com/WillBooster/jsonc/actions/workflows/test.yml)
[![semantic-release](https://img.shields.io/badge/%20%20%F0%9F%93%A6%F0%9F%9A%80-semantic--release-e10079.svg)](https://github.com/semantic-release/semantic-release)
[![wbfy](https://img.shields.io/badge/wbfy-22.24.0-1e90ff.svg)](https://github.com/WillBooster/shared/tree/main/packages/wbfy)

Zero-dependency parser, stringifier, and editor for JSONC (JSON with comments and trailing commas) written in TypeScript.
Comments survive `parse` and `stringify`, and edits of a document keep the formatting too. It runs in Node.js, Bun,
browsers, and Cloudflare Workers.

[jsonc-parser](https://github.com/microsoft/node-jsonc-parser) by Microsoft, which Visual Studio Code uses, is the
established JSONC library for JavaScript, and we are grateful to its authors and contributors. It covers more than this
package does, so choose it when you need more than the scope below: a scanner, syntax nodes with their
positions, a formatter, or values recovered from malformed text. This package is written from scratch and contains no
code from it. We thank its authors, and Nicolas Seriot and the contributors of
[JSONTestSuite](https://github.com/nst/JSONTestSuite), for the behavior and the test data that this package is tested
against.

## Support Scope

This package maintains only what WillBooster uses:

- The syntax is JSON ([RFC 8259](https://www.rfc-editor.org/rfc/rfc8259)) with `//` and `/* */` comments, trailing
  commas, and a leading byte order mark. JSON5 is not supported.
- Malformed text throws an error with its position. The parser never guesses.
- Parsing takes time linear in the length of the text, and arrays and objects may be nested up to 1000 levels deep.
- There are no runtime dependencies.

## Usage

```sh
npm install @willbooster/jsonc
```

```ts
import { JsoncParseError, parse, parseDocument, stringify } from '@willbooster/jsonc';

parse('{ "a": [1, 2,], /* b */ }');
// { a: [1, 2] }

const config = parse(`{
  // Why strict
  "strict": true, "lib": ["dom"] // needed by a
}`) as { strict: boolean; lib: string[] };
config.lib.push('es2023');
stringify(config);
// {
//   // Why strict
//   "strict": true,
//   "lib": [
//     "dom",
//     "es2023"
//   ] // needed by a
// }

const document = parseDocument(`{
  // Why strict
  "strict": true,
  "lib": ["dom"] // needed by a
}
`);
document.set('lib', ['dom', 'es2023']);
document.setIn(['paths', '~/*'], './src/*');
document.delete('strict');
String(document);
// {
//   "lib": ["dom", "es2023"], // needed by a
//   "paths": {
//     "~/*": "./src/*"
//   }
// }

try {
  parse('[1,\n2');
} catch (error) {
  if (error instanceof JsoncParseError) console.error(error.offset, error.line, error.column); // 5 2 2
}
```

### `parse(text, options?)`

Returns the value as `unknown`. Validate it before you use it.

| Option               | Default | Description                                                                                       |
| -------------------- | ------- | ------------------------------------------------------------------------------------------------- |
| `allowTrailingComma` | `true`  | Whether a comma may follow the last element or property. Some readers of JSONC reject such files. |
| `uniqueKeys`         | `false` | Whether a duplicate key in an object throws an error.                                             |

- The last one of duplicate keys counts, as in `JSON.parse`, unless `uniqueKeys` is set.
- Every key, including `__proto__`, becomes an own property of a plain object.
- Malformed text, text without a value, and too deep nesting throw `JsoncParseError`. Its `offset` starts from 0, and its
  `line` and `column` start from 1.

### `visit(text, visitor, options?)`

Read a large string without building a tree or a result object. For example, sum every price in an array:

```ts
import { visit } from '@willbooster/jsonc';

let total = 0;
visit('[{"price":3},{"price":4}]', {
  onValue(value, path) {
    if (path.length === 2 && path[1] === 'price' && typeof value === 'number') total += value;
  },
});
```

- `onBegin(kind, path, offset)` and `onEnd(kind, path, end)` surround each `'object'` or `'array'`.
  `onValue(value, path, offset, end)` receives each string, number, boolean, or null. All callbacks are optional.
- `onKey(key, path, offset, end)` runs after a complete object key, before its colon or value. Its path includes
  the decoded key and its range includes the quotes. It fires even when the colon or value is missing. With
  `uniqueKeys`, a duplicate throws before that key's callback.
- Paths start at `[]` and contain decoded property names and numeric array indices. The parser reuses the path.
  Copy it with `[...path]` to keep it. Positions count UTF-16 code units from zero. Ends are exclusive.
- Options and syntax errors match `parse`. Callbacks run in source order, including duplicate properties by default.
  With `uniqueKeys`, the parser remembers keys in open objects. An error can follow earlier callbacks, so wait for
  `visit` to finish before using results that require valid input.

### `stringify(value, options?)`

Writes a value as `JSON.stringify(value, undefined, 2)` does, with the comments of the objects and arrays that `parse`
returned. The option `indent` takes the number of spaces, or a string of spaces and tabs, for each level: 1 to 10
characters, 2 spaces by default. `undefined` or `bigint` as the value, `NaN`, and infinite numbers throw `TypeError`,
and nesting deeper than 1000 levels throws `RangeError`. Getters are read more than once, so they must return the same
value each time.

| Comment                                                       | Where `stringify` writes it                           |
| ------------------------------------------------------------- | ----------------------------------------------------- |
| Above a property, an element, or the whole value              | The same, with blank lines before and after it        |
| Behind one of them, or behind an opening bracket, in its line | The same                                              |
| Below the last property or element, or below the whole value  | The same                                              |
| In an empty object or array                                   | The same                                              |
| Block comment in front of a property or element in its line   | The same, but in a line above if it has several lines |
| Between a key and its value                                   | In front of the key, or above it if it is `// text`   |
| Between a value and a comma in a later line                   | Above the next property or element, or below the last |

- Comments between a key and its value keep their order. A block comment before a line comment moves above the key
  with it.
- Comments belong to the objects and arrays themselves, but are not visible in them: `JSON.stringify`,
  `structuredClone`, and comparisons ignore them. A copy such as `{ ...value }` or `value.map(...)` has none of its own,
  while objects and arrays inside it keep theirs.
- When you change an object or array in place, each comment stays with its key or element, and is not written if that is
  gone. This includes comments above it with a blank line in between, except above the first entry: those stay at the
  top, as do all in an empty object or array.
- The comments of a property stay when its value changes. An element that you replace loses its comments.
- Once an array has changed, equal strings, numbers, booleans, or `null`s in it lose their comments, since nothing tells
  which of them each comment belongs to.
- Comments around a text whose value is not an object or array are lost, and so are those inside a value that a later
  duplicate of its key replaces, or inside one with a `toJSON` method.
- Blank lines without a comment are not kept, and line breaks become LF.

Values of a document's `toJS`, `get`, and `getIn` keep comments in the same way. Use `parseDocument` to change a file
without reformatting it.

### `parseDocument(text, options?)`

Takes the same options and returns a document. The text may also hold only comments, or nothing at all.

| Method                                  | Description                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `toString()`                            | Returns the text. Without edits, it is exactly the input.                                         |
| `toJS()`                                | Returns the whole value, or `undefined` if the document holds none.                               |
| `has(key)`, `hasIn(path)`               | Tells whether there is a value.                                                                   |
| `get(key)`, `getIn(path)`               | Returns a plain JavaScript value, or `undefined` if there is none.                                |
| `set(key, value)`, `setIn(path, value)` | Changes or adds a value. `setIn` creates missing objects and arrays, and `[]` is the whole value. |
| `delete(key)`, `deleteIn(path)`         | Deletes a value and returns whether there was one.                                                |
| `getComments()`, `getComments(path)`    | Lists the comments of the document, or those inside a value.                                      |

A path is an array of keys and array indices, such as `['jobs', 0, 'name']`.

Setting a value changes only what differs from the current one, at any depth, and a value equal to the current one
changes nothing:

- New properties go behind the property that they follow in the new object, and `set` with a new key appends. To prepend
  one, pass it first: `document.setIn([], { $schema, ...(document.toJS() as object) })`. This works unless the object has
  array indices such as `"0"` as keys, which JavaScript always lists first and in ascending order. Existing properties
  keep their order.
- Elements that an array keeps stay as they are, and move along with their comments if their order changes. In arrays
  with a million pairs of equal elements or more, comments of equal elements may be lost or swapped.
- Where a single other element is left between those before and after the change, the new one replaces the old one in
  place and gets its comments. Otherwise, the old ones are deleted with their comments and the new ones inserted. To keep
  the comments of an object that changes together with its neighbors, set its changed properties by their paths.
- New text follows the indentation, line breaks, and spacing of the document.
- `set` and `delete` treat duplicate keys as `parse` does: `set` changes the last one, and `delete` deletes all.

A comment belongs to an element or property if it is in the same line, or in the lines directly above it. It stays there
when neighbors change, and is deleted with it. A comment that a blank line separates from what follows, or that shares a
line with the opening bracket only, belongs to the surrounding object or array.

Values are written as `JSON.stringify` does, except that `NaN` and infinite numbers throw. Comments that `stringify` would
write are left out. An edit that throws leaves the document as it was. Adding or deleting an entry rewrites the object or
array around it, so change many entries of a large one with a single `setIn`.

Each comment has its `text`, its `offset`, and `isFullLine`, which tells whether nothing else is in its lines. To find the
comments that an edit deletes, compare the results of `getComments` before and after it.

## Migrating from jsonc-parser

| jsonc-parser                                      | @willbooster/jsonc                                        |
| ------------------------------------------------- | --------------------------------------------------------- |
| `parse(text, errors, { allowTrailingComma })`     | `parse(text, { allowTrailingComma })`, which throws       |
| `printParseErrorCode(error.error)`                | `error.message`                                           |
| `getNodeValue(parseTree(text))`                   | `parse(text)`                                             |
| `findNodeAtLocation(parseTree(text), path)`       | `parseDocument(text).hasIn(path)` or `.getIn(path)`       |
| `applyEdits(text, modify(text, path, value))`     | `document.setIn(path, value)`, then `document.toString()` |
| `applyEdits(text, modify(text, path, undefined))` | `document.deleteIn(path)`, then `document.toString()`     |

There is no counterpart of `stripComments`, which keeps the rest of the text as it is. Trailing commas are accepted by
default, and a leading byte order mark is not an error.

## Development

```sh
mise install
git submodule update --init
bun install --frozen-lockfile
bun run verify
bun run test
```

`test/fixtures/json-test-suite` is a submodule under [its own license](https://github.com/nst/JSONTestSuite/blob/master/LICENSE).
It is not a part of the npm package.
