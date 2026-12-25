import type { ParseError } from 'jsonc-parser';
import { parse as parseWithOracle } from 'jsonc-parser';
import { expect, test } from 'vitest';

import { JsoncParseError, parse, parseDocument, stringify } from '../../src/index.js';
import type { Random } from '../helpers/random.js';
import { createRandom } from '../helpers/random.js';

const CASE_COUNT = 10_000;
const TIMEOUT = 60_000;
const KEYS = ['a', 'b', 'c', '__proto__'];
const LINE_BREAKS = ['\n', '\r\n', '\r'];

test(
  'parse accepts, reads, and rejects the same texts as jsonc-parser',
  () => {
    const random = createRandom(1);
    const tokens = ['{', '}', '[', ']', ',', ',', ':', '"a"', '"b":', '"a":', '1', '-0.5e1', 'null', 'true', ' ', '\n'];
    const fragments = [
      '\r',
      '/',
      '*',
      '//',
      '/* */',
      '"',
      '\\',
      String.raw`"\u0061\n"`,
      '\t',
      '0',
      '.',
      'e',
      'あ',
      '\u2028',
    ];
    const alphabet = [...tokens, ...fragments];
    let acceptedCount = 0;
    for (let i = 0; i < CASE_COUNT * 10; i++) {
      const text = random.pick([
        () => random.text(alphabet, 8),
        () => mutate(random, writeValue(random, createValue(random, 3))),
      ])();
      const allowTrailingComma = random.pick([true, false]);
      const errors: ParseError[] = [];
      const expected: unknown = parseWithOracle(text.replace(/^\uFEFF/, ''), errors, { allowTrailingComma });
      const actual = getResult(() => parse(text, { allowTrailingComma }));
      const message = JSON.stringify({ text, allowTrailingComma });
      expect(actual === undefined, message).toBe(errors.length > 0);
      // jsonc-parser sets the prototype for this key.
      if (actual && !text.includes('__proto__')) expect(actual.value, message).toEqual(expected);
      if (actual) acceptedCount++;
    }
    // Guards against a generator whose texts are nearly all valid or nearly all malformed.
    expect(acceptedCount).toBeGreaterThan(CASE_COUNT);
    expect(acceptedCount).toBeLessThan(CASE_COUNT * 9);
  },
  TIMEOUT
);

test(
  'parse accepts, reads, and rejects the same texts without comments as JSON.parse',
  () => {
    const random = createRandom(2);
    for (let i = 0; i < CASE_COUNT * 5; i++) {
      const text = mutate(random, JSON.stringify(createValue(random, 3), undefined, random.integer(3)));
      // Two mutations may write a comment.
      if (text.includes('/')) continue;
      const expected = getResult(() => JSON.parse(text) as unknown, SyntaxError);
      const actual = getResult(() => parse(text, { allowTrailingComma: false }));
      expect(actual, JSON.stringify(text)).toEqual(expected);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    }
  },
  TIMEOUT
);

test(
  'edits have the same effect as on plain values',
  () => {
    const random = createRandom(3);
    for (let i = 0; i < CASE_COUNT; i++) {
      const text = writeValue(random, createValue(random, 3));
      const document = parseDocument(text);
      expect(document.toString()).toBe(text);
      for (let j = 0; j < 4; j++) {
        const before = document.toString();
        const model = { root: document.toJS() };
        const path = pickPath(random, model.root);
        const isDeletion = path.length > 0 && random.integer(3) === 0;
        const value = random.pick([() => createValue(random, 2), () => change(random, document.getIn(path))])();
        const message = JSON.stringify({ before, path, value, isDeletion });
        if (isDeletion) {
          expect(document.deleteIn(path), message).toBe(deleteInModel(model, path));
        } else {
          document.setIn(path, value);
          setInModel(model, path, value);
        }
        expect(document.toJS(), message).toEqual(model.root);
        expect(parse(document.toString()), message).toEqual(model.root);

        const after = document.toString();
        if (!isDeletion) document.setIn(path, value);
        document.setIn([], document.toJS());
        expect(document.toString(), message).toBe(after);
      }
    }
  },
  TIMEOUT
);

test(
  'stringify keeps all values and comments, and its output stays the same when parsed and written again',
  () => {
    const random = createRandom(5);
    for (let i = 0; i < CASE_COUNT * 2; i++) {
      let id = 0;
      const text = writeValue(random, [createValue(random, 3)], () => `<${id++}>`);
      const value = parse(text);
      const written = stringify(value);
      const message = JSON.stringify({ text, written });
      expect(parse(written), message).toEqual(value);
      expect(stringify(parse(written)), message).toBe(written);
      const ids = Array.from({ length: id }, (_, index) => `<${index}>`).filter((mark) => text.includes(mark));
      const lostIds = ids.filter((mark) => !written.includes(mark));
      expect(lostIds, message).toEqual([]);

      const changed = change(random, value);
      expect(parse(stringify(changed)), message).toEqual(changed);
    }
  },
  TIMEOUT
);

test(
  'comments stay with their elements',
  () => {
    const random = createRandom(4);
    for (let i = 0; i < CASE_COUNT; i++) {
      const ids = Array.from({ length: random.integer(6) }, (_, id) => id);
      const text = writeCommentedArray(random, ids);
      const document = parseDocument(text);
      const values = parse(text) as number[];
      const expectOwnCommentsEverywhere = (): void => {
        document.setIn([], values);
        expect(document.toJS()).toEqual(values);
        expectOwnComments(random, document.toString(), values, text);
        expectOwnComments(random, stringify(values), values, text);
      };
      for (let j = random.integer(4); j > 0; j--) values.splice(random.integer(values.length + 1), 1);
      expectOwnCommentsEverywhere();
      if (random.pick([true, false])) values.sort(() => random.integer(3) - 1);
      for (let j = random.integer(3); j > 0; j--) values.splice(random.integer(values.length + 1), 0, 100 + j);
      expectOwnCommentsEverywhere();
    }
  },
  TIMEOUT
);

/** Deletes the elements one by one, which shows that the comments are not only in order but next to their elements. */
function expectOwnComments(random: Random, result: string, values: readonly number[], text: string): void {
  const document = parseDocument(result);
  const message = JSON.stringify({ text, result });
  expect(document.toJS(), message).toEqual(values);
  for (let remaining = values; ;) {
    const comments = document.getComments().map((comment) => comment.text);
    const expected = remaining.flatMap((id) => comments.filter((comment) => comment.includes(`<${id}>`)));
    expect(comments, message).toEqual(expected);
    for (const id of remaining.filter((value) => value < 100)) {
      const count = comments.filter((comment) => comment.includes(`<${id}>`)).length;
      expect(count, message).toBe(text.split(`<${id}>`).length - 1);
    }
    if (remaining.length === 0) break;
    const index = random.integer(remaining.length);
    remaining = remaining.toSpliced(index, 1);
    document.delete(index);
  }
}

/** Writes each element with comments that name it, in the places where they belong to it. */
function writeCommentedArray(random: Random, ids: number[]): string {
  const lineBreak = random.pick(LINE_BREAKS);
  const hasTrailingComma = random.pick([true, false]);
  let text = '[';
  for (const [index, id] of ids.entries()) {
    const startsLine = random.integer(4) > 0;
    if (startsLine) text += lineBreak.repeat(1 + random.integer(2)) + '  ';
    // A line comment after the previous element needs a line break.
    else if (/\/\/[^\r\n]*$/.test(text)) text += lineBreak;
    if (startsLine && random.pick([true, false])) text += `// <${id}>${lineBreak}  `;
    if (random.integer(3) === 0) text += `/* <${id}> */ `;
    text += id;
    if (random.integer(3) === 0) text += ` /* <${id}> */`;
    const comment = random.pick(['', '', ` // <${id}>`, ` /* <${id}> */`]);
    const hasComma = index < ids.length - 1 || hasTrailingComma;
    text += hasComma ? random.pick([`,${comment}`, `${lineBreak}  ,${comment}`, `${comment}${lineBreak}  ,`]) : comment;
    if (comment !== '') text += lineBreak;
  }
  return `${text}${random.pick(['', ' ', lineBreak])}${/\/\/[^\r\n]*$/.test(text) ? lineBreak : ''}]`;
}

function createValue(random: Random, depth: number): unknown {
  const kind = random.integer(depth > 0 ? 4 : 2);
  if (kind === 0) return random.pick([JSON.parse('null'), true, false, 0, -1.5, 1e21]);
  if (kind === 1) return random.text(['a', '"', '\\', '\n', '//', '/*', '*/', 'あ', '😀'], 3);
  const children = Array.from({ length: random.integer(4) }, () => createValue(random, depth - 1));
  return kind === 2 ? children : Object.fromEntries(children.map((child) => [random.pick(KEYS), child]));
}

/** Changes a part of the value, so that the rest continues. */
function change(random: Random, value: unknown): unknown {
  if (Array.isArray(value)) {
    const elements = value.flatMap((element) => random.pick([[element], [element], [], [change(random, element)]]));
    elements.splice(random.integer(elements.length + 1), 0, createValue(random, 1));
    return elements;
  }
  if (typeof value !== 'object' || value === null) return createValue(random, 1);
  const entries = Object.entries(value).filter(() => random.integer(4) > 0);
  entries.splice(random.integer(entries.length + 1), 0, [random.pick(KEYS), createValue(random, 1)]);
  return Object.fromEntries(entries.map(([key, child]) => [key, random.pick([child, change(random, child)])]));
}

/** Writes the value with random whitespace, comments, trailing commas, and duplicate keys unless comments are given. */
function writeValue(random: Random, value: unknown, createComment?: () => string): string {
  const lineBreak = random.pick(LINE_BREAKS);
  const gap = (): string => {
    if (random.pick([true, false])) return '';
    const comment = createComment?.() ?? 'c';
    const parts = [`/* ${comment} */`, `// ${comment}${lineBreak}`, `/* ${comment}${lineBreak} */`];
    const spaces = [' ', lineBreak, `${lineBreak}  `, '\t'];
    return random.text(spaces, 2) + random.pick(['', ...parts]) + random.text(spaces, 2);
  };
  const write = (child: unknown): string => gap() + writeBare(child) + gap();
  const writeBare = (child: unknown): string => {
    if (typeof child !== 'object' || child === null) return JSON.stringify(child);
    const isArray = Array.isArray(child);
    const entries = isArray
      ? child.map((element) => write(element))
      : Object.entries(child).map(([key, element]) => `${gap()}${JSON.stringify(key)}${gap()}:${write(element)}`);
    // Comments in overridden values are lost.
    if (!isArray && !createComment && random.integer(4) === 0) entries.unshift(...entries.slice(0, 1));
    const content = entries.join(',') + (entries.length > 0 && random.pick([true, false]) ? `,${gap()}` : gap());
    return isArray ? `[${content}]` : `{${content}}`;
  };
  return random.pick(['', '\uFEFF']) + write(value);
}

function mutate(random: Random, text: string): string {
  if (random.pick([true, false])) return text;
  const position = random.integer(text.length + 1);
  const inserted = random.pick(['', ',', '"', ']', '}', '1', '\\', '/', ' ']);
  return text.slice(0, position) + inserted + text.slice(position + random.integer(2));
}

/** Picks the path of an existing value or a new one. */
function pickPath(random: Random, root: unknown): (string | number)[] {
  const path: (string | number)[] = [];
  let value = root;
  while (typeof value === 'object' && value !== null && random.integer(4) > 0) {
    const key = Array.isArray(value) ? random.integer(value.length + 1) : random.pick(KEYS);
    path.push(key);
    value = Object.hasOwn(value, key) ? (value as Record<string | number, unknown>)[key] : undefined;
  }
  return path;
}

function setInModel(model: { root: unknown }, path: (string | number)[], value: unknown): void {
  const [parent, key] = findParent(model, path);
  Object.defineProperty(parent, key, { configurable: true, enumerable: true, value, writable: true });
}

function deleteInModel(model: { root: unknown }, path: (string | number)[]): boolean {
  const [parent, key] = findParent(model, path);
  if (!Object.hasOwn(parent, key)) return false;
  if (Array.isArray(parent)) parent.splice(key as number, 1);
  else Reflect.deleteProperty(parent, key);
  return true;
}

function findParent(model: { root: unknown }, path: (string | number)[]): [object, string | number] {
  let parent: object = model;
  let key: string | number = 'root';
  for (const next of path) {
    parent = (Object.getOwnPropertyDescriptor(parent, key) as { value: object }).value;
    key = next;
  }
  return [parent, key];
}

function getResult(
  read: () => unknown,
  errorClass: new (...args: never[]) => Error = JsoncParseError
): { value: unknown } | undefined {
  try {
    return { value: read() };
  } catch (error) {
    if (error instanceof errorClass) return undefined;
    throw error;
  }
}
