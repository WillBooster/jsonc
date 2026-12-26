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
    const comments = getComments(value) ?? NO_COMMENTS;
    const identities = isArray && comments.entries.size > 0 ? ([] as unknown[]) : undefined;
    const entries: Entry[] = [];
    for (const [key, child] of isArray ? (value as unknown[]).entries() : Object.entries(value)) {
      identities?.push(getIdentity(child));
      const text = this.write(child, String(key), innerIndent, depth + 1, true);
      if (isArray) entries.push({ comments: undefined, text: text ?? 'null' });
      else if (text !== undefined)
        entries.push({ comments: comments.entries.get(key), text: `${JSON.stringify(key)}: ${text}` });
    }

    if (identities) matchElements(comments, identities, entries);
    const header = comments.header.map((comment) => ` ${indentComment(comment, indent)}`).join('');
    const lines = writeLines({ head: comments.head, entries, tail: comments.tail }, innerIndent);
    const [opening, closing] = isArray ? '[]' : '{}';
    if (lines.length > 0) return `${opening}${header}\n${lines.join('\n')}\n${indent}${closing}`;
    if (header === '') return `${opening}${closing}`;
    const separator = header.includes('//') || header.includes('\n') ? `\n${indent}` : ' ';
    return `${opening}${header}${separator}${closing}`;
  }
}

/**
 * Assigns comments to the entries as read, even if a toJSON method mutated the array. In a changed array, only elements that are and were
 * unique have any, since nothing tells which of several equal ones the comments belong to.
 */
function matchElements(
  { elements: parsed, entries, identities }: ContainerComments,
  elements: readonly unknown[],
  written: Entry[]
): void {
  if (parsed?.length === elements.length && parsed.every((element, i) => element === elements[i])) {
    for (const [i, entry] of written.entries()) entry.comments = entries.get(i);
    return;
  }

  const current = new Map<unknown, number>();
  for (const identity of identities.values()) current.set(identity, -1);
  for (let i = 0; i < elements.length; i++) {
    const identity = elements[i];
    const index = current.get(identity);
    if (index === -1) current.set(identity, i);
    else if (index !== undefined) current.delete(identity);
  }
  if (parsed) excludeRepeated(current, parsed);
  for (const [index, identity] of identities) {
    const target = current.get(identity);
    if (target !== undefined && target >= 0) (written[target] as Entry).comments = entries.get(index);
  }
}

function excludeRepeated(indices: Map<unknown, number>, parsed: readonly unknown[]): void {
  const seen = new Set<unknown>();
  for (const identity of parsed) {
    if (!indices.has(identity)) continue;
    if (seen.has(identity)) indices.delete(identity);
    else seen.add(identity);
  }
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
      addComments(comments.before);
      appendEntry(comments, content, indent, lines);
    } else lines.push(indent + content);
  }
  addComments(tail);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function appendEntry({ inline, after }: EntryComments, content: string, indent: string, lines: string[]): void {
  let line = indent;
  for (const comment of inline) line += comment + ' ';
  line += content;
  let hasLineComment = false;
  for (const comment of after) {
    const indented = indentComment(comment, indent);
    if (hasLineComment && comment.includes('\n')) lines.push(indent + indented);
    else line += ' ' + indented;
    if (comment.startsWith('//')) hasLineComment = true;
  }
  lines.push(line);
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
