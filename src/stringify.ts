import { groupIndices } from './align.js';
import type { ContainerComments } from './comments.js';
import { getComments, getIdentity, getTextComments, isObject } from './comments.js';
import { assertFinite, toJsonValue } from './format.js';
import type { EntryComments } from './scan.js';
import { MAX_DEPTH } from './text.js';

export interface StringifyOptions {
  /** The number of spaces, or the spaces and tabs, that indent each level. Defaults to 2. */
  indent?: number | string;
}

interface Entry {
  comments: EntryComments | undefined;
  text: string;
}

/** The content of an array, an object, or a text. */
interface Content {
  head: readonly string[];
  entries: readonly Entry[];
  tail: readonly string[];
}

const NO_COMMENTS: ContainerComments = {
  header: [],
  head: [],
  entries: new Map(),
  tail: [],
  identities: new Map(),
  elements: undefined,
};

/**
 * Writes the value as `JSON.stringify(value, undefined, 2)` does, with the comments of the arrays and objects in it that
 * `parse` returned.
 *
 * @throws {TypeError} if the value is not representable in JSON, such as `undefined`, `NaN`, or a `bigint`.
 * @throws {RangeError} if the value is nested more than 1000 levels deep, or if the indentation is invalid.
 */
export function stringify(value: unknown, options?: StringifyOptions): string {
  const text = new Writer(readIndent(options?.indent ?? 2)).write(value);
  if (text === undefined) throw new TypeError(`Cannot write a value of type ${typeof value} in JSON.`);
  const comments = isObject(value) ? getTextComments(value) : undefined;
  if (!comments) return text;
  const entry = comments.entries.get(0);
  const entries = [{ comments: entry, text }];
  return writeLines({ head: comments.head, entries, tail: comments.tail }, '').join('\n');
}

class Writer {
  readonly #indentUnit: string;
  /** The arrays and objects that `JSON.stringify` cannot write, because of comments or a `toJSON` method in them. */
  readonly #special = new Set<object>();

  constructor(indentUnit: string) {
    this.#indentUnit = indentUnit;
  }

  /**
   * Returns undefined for a value that has no JSON, as `JSON.stringify` does.
   *
   * @param isInspected Whether `#inspect` has seen the value.
   */
  write(value: unknown, key = '', indent = '', depth = 1, isInspected = false): string | undefined {
    const isConverted = hasToJson(value);
    const written = isConverted ? toJsonValue(value, key) : value;
    if (typeof written === 'number') assertFinite(written);
    if (!isObject(written)) return JSON.stringify(written) as string | undefined;

    if (isConverted || !isInspected) this.#inspect(written, depth);
    if (this.#special.has(written)) return this.#writeContainer(written, indent, depth);
    const text = JSON.stringify(written, undefined, this.#indentUnit);
    // Line breaks in strings are escaped.
    return indent === '' ? text : text.replaceAll('\n', `\n${indent}`);
  }

  /** Checks the value and finds the special ones in it. Values with a `toJSON` method are checked when written. */
  #inspect(value: object, depth: number): boolean {
    if (depth > MAX_DEPTH) throw new RangeError(`The value is nested more than ${MAX_DEPTH} levels deep.`);
    let isSpecial = getComments(value) !== undefined;
    for (const child of Array.isArray(value) ? (value as unknown[]) : Object.values(value)) {
      if (typeof child === 'number') assertFinite(child);
      else if (hasToJson(child) || (isObject(child) && this.#inspect(child, depth + 1))) isSpecial = true;
    }
    if (isSpecial) this.#special.add(value);
    return isSpecial;
  }

  #writeContainer(value: object, indent: string, depth: number): string {
    const innerIndent = indent + this.#indentUnit;
    const isArray = Array.isArray(value);
    const texts = new Map<unknown, string>();
    for (const [key, child] of isArray ? (value as unknown[]).entries() : Object.entries(value)) {
      const text = this.write(child, String(key), innerIndent, depth + 1, true);
      if (isArray) texts.set(key, text ?? 'null');
      else if (text !== undefined) texts.set(key, `${JSON.stringify(key)}: ${text}`);
    }

    const comments = getComments(value) ?? NO_COMMENTS;
    const header = comments.header.map((comment) => ` ${indentComment(comment, indent)}`).join('');
    const lines = writeLines(placeComments(comments, texts, isArray ? value : undefined), innerIndent);
    const [opening, closing] = isArray ? '[]' : '{}';
    if (lines.length > 0) return `${opening}${header}\n${lines.join('\n')}\n${indent}${closing}`;
    if (header === '') return `${opening}${closing}`;
    const separator = header.includes('//') || header.includes('\n') ? `\n${indent}` : ' ';
    return `${opening}${header}${separator}${closing}`;
  }
}

/** Assigns the comments to the entries that `texts` has by their keys or indices. */
function placeComments(
  comments: ContainerComments,
  texts: ReadonlyMap<unknown, string>,
  elements: readonly unknown[] | undefined
): Content {
  const { entries, head, tail } = comments;
  const commentsByPlace = elements ? matchElements(comments, elements) : entries;
  const written = Array.from(texts, ([place, text]): Entry => ({ comments: commentsByPlace.get(place), text }));
  return { head, entries: written, tail };
}

/**
 * Returns the comments by the current indices of their elements. In a changed array, only elements that are and were
 * unique have any, since nothing tells which of several equal ones the comments belong to.
 */
function matchElements(
  { elements: parsed, entries, identities }: ContainerComments,
  elements: readonly unknown[]
): ReadonlyMap<unknown, EntryComments> {
  if (entries.size === 0) return entries;
  const current = elements.map((element) => getIdentity(element));
  if (parsed?.length === current.length && parsed.every((element, i) => element === current[i])) return entries;

  const candidates = new Set(identities.values());
  const parsedIndices = parsed && groupIndices(parsed, (i) => candidates.has(parsed[i]));
  const currentIndices = groupIndices(current, (i) => candidates.has(current[i]));
  const result = new Map<unknown, EntryComments>();
  for (const [index, identity] of identities) {
    const indices = currentIndices.get(identity);
    const isUnique = indices?.length === 1 && (parsedIndices?.get(identity)?.length ?? 1) === 1;
    if (isUnique) result.set(indices[0], entries.get(index) as EntryComments);
  }
  return result;
}

function writeLines({ entries, head, tail }: Content, indent: string): string[] {
  const lines: string[] = [];
  const addComments = (comments: readonly string[]): void => {
    for (const comment of comments) {
      if (comment !== '') lines.push(indent + indentComment(comment, indent));
      else if (lines.length > 0 && lines.at(-1) !== '') lines.push('');
    }
  };
  addComments(head);
  for (const [i, { comments, text }] of entries.entries()) {
    const content = i < entries.length - 1 ? `${text},` : text;
    if (comments) {
      const { above, behind } = splitAfter(comments.after);
      addComments(comments.before);
      addComments(above);
      const after = behind.map((comment) => indentComment(comment, indent));
      lines.push(indent + [...comments.inline, content, ...after].join(' '));
    } else {
      lines.push(indent + content);
    }
  }
  addComments(tail);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** Behind a line comment, others become a part of it, except that those with several lines go above. */
function splitAfter(comments: readonly string[]): { above: string[]; behind: string[] } {
  const lineCommentIndex = comments.findIndex((comment) => comment.startsWith('//'));
  const isAbove = (comment: string, i: number): boolean =>
    lineCommentIndex !== -1 && i > lineCommentIndex && comment.includes('\n');
  return {
    above: comments.filter((comment, i) => isAbove(comment, i)),
    behind: comments.filter((comment, i) => !isAbove(comment, i)),
  };
}

function indentComment(comment: string, indent: string): string {
  return comment.replaceAll(/\n(?!\n)/g, `\n${indent}`);
}

function readIndent(indent: number | string): string {
  const unit =
    typeof indent === 'number' && Number.isInteger(indent) && indent > 0 ? ' '.repeat(indent) : String(indent);
  // `JSON.stringify` ignores what exceeds this length.
  if (!/^[\t ]{1,10}$/.test(unit)) throw new RangeError('The indentation must be 1 to 10 spaces or tabs.');
  return unit;
}

function hasToJson(value: unknown): boolean {
  // `JSON.stringify` ignores the method on the prototypes of other primitives.
  const mayHaveMethod = isObject(value) || typeof value === 'function' || typeof value === 'bigint';
  return mayHaveMethod && typeof (value as { toJSON?: unknown }).toJSON === 'function';
}
