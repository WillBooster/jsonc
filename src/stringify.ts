import { groupIndices } from './align.js';
import type { ContainerComments } from './comments.js';
import { getComments, getIdentity, getTextComments, isObject } from './comments.js';
import { assertFinite, toJsonValue } from './format.js';
import type { EntryComments } from './scan.js';
import { MAX_DEPTH, pushAll } from './text.js';

export interface StringifyOptions {
  /** The number of spaces, or the spaces and tabs, that indent each level. Defaults to 2. */
  indent?: number | string;
}

interface Entry {
  comments: EntryComments | undefined;
  /** Comments between the previous entry and a blank line, including those of deleted entries. */
  detached: readonly string[];
  text: string;
}

/** The content of an array, an object, or a text. */
interface Content {
  head: readonly string[];
  entries: readonly Entry[];
  tail: readonly string[];
}

const NO_COMMENTS: ContainerComments = { header: [], head: [], entries: new Map(), tail: [], parsed: [] };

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
  const entries = [{ comments: entry, detached: [], text }];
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
// code-gauge-allow functionCognitiveComplexity -- both kinds of comments follow the same survivors.
function placeComments(
  { entries, head, parsed, tail }: ContainerComments,
  texts: ReadonlyMap<unknown, string>,
  elements: readonly unknown[] | undefined
): Content {
  const current = elements?.map((element) => getIdentity(element));
  const indices = current && matchElements(parsed, current);
  const endIndices = current && matchEnds(parsed, current);
  const commentsByPlace = new Map<unknown, EntryComments>();
  const detachedByPlace = new Map<unknown, readonly string[]>();
  // Detached comments of deleted entries go behind the last entry before them that is still there, or else to the top.
  const detachedByPreviousPlace = new Map<unknown, string[]>();
  const newHead = [...head];
  let orphans = newHead;
  for (const [i, key] of parsed.entries()) {
    const comments = entries.get(indices ? i : key);
    const place = indices ? indices.get(i) : key;
    if (comments && texts.has(place)) commentsByPlace.set(place, comments);
    // Detached comments do not belong to the element, so that it may be any of several equal ones.
    const position = place ?? endIndices?.get(i);
    if (texts.has(position)) {
      if (comments) detachedByPlace.set(position, comments.detached);
      orphans = [];
      detachedByPreviousPlace.set(position, orphans);
    } else if (comments) {
      pushAll(orphans, comments.detached);
    }
  }

  let carried: readonly string[] = [];
  const written = Array.from(texts, ([place, text]): Entry => {
    const detached = [...carried, ...(detachedByPlace.get(place) ?? [])];
    carried = detachedByPreviousPlace.get(place) ?? [];
    return { comments: commentsByPlace.get(place), detached, text };
  });
  return { head: newHead, entries: written, tail: [...carried, ...tail] };
}

/**
 * Maps the indices of parsed elements to the current ones. In a changed array, only elements that are and were unique
 * have any, since nothing tells which of several equal ones the comments belong to.
 */
function matchElements(parsed: readonly unknown[], current: readonly unknown[]): Map<number, number> {
  if (parsed.length === 0) return new Map();
  if (parsed.length === current.length && parsed.every((element, i) => element === current[i])) {
    return new Map(parsed.map((_, i) => [i, i]));
  }
  const currentIndices = groupIndices(current);
  const result = new Map<number, number>();
  for (const [element, [index, ...others]] of groupIndices(parsed)) {
    const [currentIndex, ...currentOthers] = currentIndices.get(element) ?? [];
    if (index === undefined || currentIndex === undefined || others.length + currentOthers.length > 0) continue;
    result.set(index, currentIndex);
  }
  return result;
}

/** Maps the indices of the elements before the first change and behind the last one. */
function matchEnds(parsed: readonly unknown[], current: readonly unknown[]): Map<number, number> {
  const result = new Map<number, number>();
  const shorterLength = Math.min(parsed.length, current.length);
  let prefix = 0;
  for (; prefix < shorterLength && parsed[prefix] === current[prefix]; prefix++) result.set(prefix, prefix);
  for (let i = 1; i <= shorterLength - prefix && parsed.at(-i) === current.at(-i); i++) {
    result.set(parsed.length - i, current.length - i);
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
  for (const [i, { comments, detached, text }] of entries.entries()) {
    addComments(detached);
    const content = i < entries.length - 1 ? `${text},` : text;
    if (comments) {
      addComments(comments.before);
      const after = comments.after.map((comment) => indentComment(comment, indent));
      lines.push(indent + [...comments.inline, content, ...after].join(' '));
    } else {
      lines.push(indent + content);
    }
  }
  addComments(tail);
  if (lines.at(-1) === '') lines.pop();
  return lines;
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
