import { Editor } from './edit.js';
import { JsoncParseError } from './error.js';
import type { JsonValue } from './format.js';
import { assertFinite } from './format.js';
import { parse } from './parse.js';
import { findComments, isBlank, isLineBreak, readKey } from './text.js';
import type { Node, ParseOptions } from './tree.js';
import { parseTree, shift } from './tree.js';

/** Keys of objects and indices of arrays, from the outermost to the innermost. */
export type JsoncPath = readonly (string | number)[];

export interface JsoncComment {
  /** The comment with its delimiters, such as `// text`. */
  text: string;
  /** 0-based index in the text of the document, in UTF-16 code units. */
  offset: number;
  /** Whether only spaces and tabs share its lines. */
  isFullLine: boolean;
}

/**
 * Parses JSON that may have comments, trailing commas, and a leading byte order mark into a document whose edits keep
 * comments and formatting. The text may hold only comments, or nothing at all.
 *
 * @throws {JsoncParseError} if the text is malformed or nested more than 1000 levels deep.
 */
export function parseDocument(text: string, options?: ParseOptions): JsoncDocument {
  return new JsoncDocument(text, options);
}

export class JsoncDocument {
  readonly #options: ParseOptions | undefined;
  #text: string;
  #root: Node | undefined;

  constructor(text: string, options?: ParseOptions) {
    this.#options = options && { ...options };
    this.#text = text;
    this.#root = parseTree(text, options);
  }

  /** Returns the text with all edits. */
  toString(): string {
    return this.#text;
  }

  /** Returns the whole value as new JavaScript values, or `undefined` if the document holds none. */
  toJS(): unknown {
    return this.getIn([]);
  }

  has(key: string | number): boolean {
    return this.hasIn([key]);
  }

  /** Returns whether there is a value at the path. */
  hasIn(path: JsoncPath): boolean {
    return this.#find(path) !== undefined;
  }

  get(key: string | number): unknown {
    return this.getIn([key]);
  }

  /** Returns the value at the path as new JavaScript values, or `undefined` if there is none. */
  getIn(path: JsoncPath): unknown {
    const node = this.#find(path);
    if (!node) return undefined;
    return parse(path.length === 0 ? this.#text : this.#text.slice(node.offset, node.end));
  }

  set(key: string | number, value: unknown): void {
    this.setIn([key], value);
  }

  /**
   * Makes the value at the path equal to what `JSON.stringify` writes for `value`, changing only what differs. Missing
   * objects and arrays on the path are created, and the index after the last element appends one.
   *
   * @throws {TypeError} if `value` is not representable in JSON, or if the path leads into a value of another type.
   * @throws {RangeError} if an index is beyond the end of its array, or if the document gets nested too deeply.
   */
  setIn(path: JsoncPath, value: unknown): void {
    const json = toJsonValue(value);
    const root = this.#root;
    const editor = new Editor(this.#text, root);
    if (!root) {
      const lastCommentEnd = findComments(this.#text).at(-1)?.end;
      const text = editor.fillEmptyDocument(lastCommentEnd, createAlongPath(path, json));
      this.#root = this.#parseEdited(text, 0);
      this.#text = text;
      return;
    }

    let node = root;
    let isMultiline = true;
    for (const [i, key] of path.entries()) {
      const container = assertContainer(node, key);
      const entry = this.#findEntry(container, key);
      if (!entry) {
        if (typeof key === 'number') assertNextIndex(key, container.entries.length);
        const added = createAlongPath(path.slice(i + 1), json);
        const property = typeof key === 'string' ? key : undefined;
        this.#replace(container, editor.append(container, property, added, isMultiline), i);
        return;
      }
      isMultiline = editor.spansLines(container);
      node = entry;
    }
    this.#replace(node, editor.update(node, json, isMultiline), path.length);
  }

  delete(key: string | number): boolean {
    return this.deleteIn([key]);
  }

  /**
   * Deletes the element, or every property with the key, along with the comments that belong to it. Returns whether there
   * was one.
   *
   * @throws {TypeError} if the path is empty.
   */
  deleteIn(path: JsoncPath): boolean {
    const key = path.at(-1);
    if (key === undefined) throw new TypeError('Cannot delete the root value.');
    const container = this.#find(path.slice(0, -1));
    const target = container && this.#findEntry(container, key);
    if (!target) return false;

    const isRemoved = (entry: Node): boolean =>
      typeof key === 'string' ? readKey(this.#text, entry.start) === key : entry === target;
    const editor = new Editor(this.#text, this.#root);
    this.#replace(container, editor.remove(container, isRemoved), path.length - 1);
    return true;
  }

  /**
   * Returns the comments inside the value at the path, or all comments of the document without a path. Compare the
   * results before and after an edit to find the comments that it deleted.
   */
  getComments(path: JsoncPath = []): JsoncComment[] {
    const node = this.#find(path);
    if (path.length > 0 && !node) return [];
    return findComments(this.#text)
      .filter(({ end, offset }) => path.length === 0 || !node || (node.offset <= offset && end <= node.end))
      .map(({ end, offset }) => ({
        text: this.#text.slice(offset, end),
        offset,
        isFullLine: this.#isFullLine(offset, end),
      }));
  }

  #isFullLine(offset: number, end: number): boolean {
    let before = offset - 1;
    while (isBlank(this.#text.charAt(before))) before--;
    let after = end;
    while (isBlank(this.#text.charAt(after))) after++;
    return (
      (before < 0 ||
        isLineBreak(this.#text.codePointAt(before)) ||
        (before === 0 && this.#text.startsWith('\uFEFF'))) &&
      (after === this.#text.length || isLineBreak(this.#text.codePointAt(after)))
    );
  }

  #find(path: JsoncPath): Node | undefined {
    let node = this.#root;
    for (const key of path) node = node && this.#findEntry(node, key);
    return node;
  }

  #findEntry(node: Node, key: string | number): Node | undefined {
    if (typeof key === 'number') return node.kind === 'array' ? node.entries[key] : undefined;
    if (node.kind !== 'object') return undefined;
    // The last one of duplicate keys counts.
    return node.entries.findLast(({ start }) => readKey(this.#text, start) === key);
  }

  /** Parses only the new text, and moves what follows it. */
  #replace(node: Node, text: string, depth: number): void {
    const { end, offset } = node;
    const distance = text.length - (end - offset);
    if (distance === 0 && this.#text.startsWith(text, offset)) return;

    const replacement = this.#parseEdited(text, depth) as Node;
    shift(replacement, 0, offset);
    if (distance !== 0) shift(this.#root as Node, end, distance);
    node.kind = replacement.kind;
    node.end = replacement.end;
    node.entries = replacement.entries;
    this.#text = this.#text.slice(0, offset) + text + this.#text.slice(end);
    // Runtimes keep the old text in memory until they read a character of the joined one.
    this.#text.codePointAt(0);
  }

  #parseEdited(text: string, depth: number): Node | undefined {
    try {
      return parseTree(text, this.#options, depth);
    } catch (error) {
      // An edit writes only valid JSONC, so nothing else can be wrong with it.
      if (error instanceof JsoncParseError) throw new RangeError('The value is nested too deeply.', { cause: error });
      throw error;
    }
  }
}

function assertContainer(node: Node, key: string | number): Node {
  if (node.kind !== (typeof key === 'string' ? 'object' : 'array')) {
    const expected = typeof key === 'string' ? 'an object' : 'an array';
    throw new TypeError(`Cannot set ${JSON.stringify(key)} because its parent is not ${expected}.`);
  }
  return node;
}

function assertNextIndex(index: number, length: number): void {
  if (index !== length) throw new RangeError(`Cannot set the index ${index} of an array with ${length} elements.`);
}

function createAlongPath(path: JsoncPath, value: JsonValue): JsonValue {
  let result = value;
  for (const key of path.toReversed()) {
    if (typeof key === 'number') assertNextIndex(key, 0);
    // `Object.fromEntries` creates own properties even for `__proto__`.
    result = typeof key === 'number' ? [result] : Object.fromEntries([[key, result]]);
  }
  return result;
}

function toJsonValue(value: unknown): JsonValue {
  const json = JSON.stringify(value, (_, nested: unknown) => {
    if (typeof nested === 'number') assertFinite(nested);
    return nested;
  }) as string | undefined;
  if (json === undefined) throw new TypeError(`Cannot write a value of type ${typeof value} in JSON.`);
  return JSON.parse(json) as JsonValue;
}
