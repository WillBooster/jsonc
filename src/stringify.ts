import { groupIndices } from './align.js';
import type { ContainerComments } from './comments.js';
import { getComments, getTextComments } from './comments.js';
import type { EntryComments } from './scan.js';
import { MAX_DEPTH, pushAll } from './text.js';

export interface StringifyOptions {
  /** The number of spaces, or the spaces and tabs, that indent each level. Defaults to 2. */
  indent?: number | string;
}

interface Entry {
  comments: EntryComments | undefined;
  /** Comments that a blank line separates from the entry, including those of deleted ones above. */
  detached: readonly string[];
  text: string;
}

/**
 * Writes the value as `JSON.stringify(value, undefined, 2)` does, with the comments of the arrays and objects in it that
 * `parse` returned.
 *
 * @throws {TypeError} if the value is not representable in JSON, such as `undefined`, `NaN`, or a `bigint`.
 * @throws {RangeError} if the value is nested more than 1000 levels deep, or if the indentation is invalid.
 */
export function stringify(value: unknown, options?: StringifyOptions): string {
  const indentUnit = readIndent(options?.indent ?? 2);
  const text = new Writer(indentUnit, findCommented(value)).write(value, '');
  if (text === undefined) throw new TypeError(`Cannot write a value of type ${typeof value} in JSON.`);
  const comments = isObject(value) ? getTextComments(value) : undefined;
  if (!comments) return text;
  const entry = comments.entries.get(0);
  return writeLines([{ comments: entry, detached: entry?.detached ?? [], text }], comments.tail, '').join('\n');
}

/**
 * Returns the arrays and objects that have comments anywhere in them.
 *
 * @throws {TypeError} if a number is not finite.
 * @throws {RangeError} if the value is nested too deeply.
 */
// code-gauge-allow functionCognitiveComplexity -- one traversal does all checks, since each costs time for large values.
export function findCommented(value: unknown): Set<unknown> {
  const commented = new Set<unknown>();
  const visit = (current: unknown, depth: number): boolean => {
    if (typeof current === 'number' && !Number.isFinite(current)) {
      throw new TypeError(`Cannot write ${current} in JSON.`);
    }
    if (!isObject(current)) return false;
    if (depth > MAX_DEPTH) throw new RangeError(`The value is nested more than ${MAX_DEPTH} levels deep.`);
    if (hasToJson(current)) {
      visit(current.toJSON(''), depth);
      return false;
    }

    let hasComments = getComments(current) !== undefined;
    for (const child of Array.isArray(current) ? (current as unknown[]) : Object.values(current)) {
      if (visit(child, depth + 1)) hasComments = true;
    }
    if (hasComments) commented.add(current);
    return hasComments;
  };
  visit(value, 1);
  return commented;
}

class Writer {
  readonly #indentUnit: string;
  readonly #commented: ReadonlySet<unknown>;

  constructor(indentUnit: string, commented: ReadonlySet<unknown>) {
    this.#indentUnit = indentUnit;
    this.#commented = commented;
  }

  /** Returns undefined for a value that has no JSON, as `JSON.stringify` does. */
  write(value: unknown, indent: string): string | undefined {
    if (this.#commented.has(value)) return this.#writeContainer(value as object, indent);
    if (!isObject(value)) return JSON.stringify(value) as string | undefined;
    const text = JSON.stringify(value, undefined, this.#indentUnit) as string | undefined;
    // Line breaks in strings are escaped.
    return indent === '' ? text : text?.replaceAll('\n', `\n${indent}`);
  }

  #writeContainer(value: object, indent: string): string {
    const innerIndent = indent + this.#indentUnit;
    const isArray = Array.isArray(value);
    const texts = new Map<unknown, string>();
    for (const [key, child] of isArray ? (value as unknown[]).entries() : Object.entries(value)) {
      const text = this.write(child, innerIndent);
      if (isArray) texts.set(key, text ?? 'null');
      else if (text !== undefined) texts.set(key, `${JSON.stringify(key)}: ${text}`);
    }

    const comments = getComments(value);
    const header = comments?.header.map((comment) => ` ${indentComment(comment, indent)}`).join('') ?? '';
    const { entries, tail } = placeComments(comments, texts, isArray ? value : undefined);
    const lines = writeLines(entries, tail, innerIndent);
    const [opening, closing] = isArray ? '[]' : '{}';
    if (lines.length > 0) return `${opening}${header}\n${lines.join('\n')}\n${indent}${closing}`;
    if (header === '') return `${opening}${closing}`;
    const separator = header.includes('//') || header.includes('\n') ? `\n${indent}` : ' ';
    return `${opening}${header}${separator}${closing}`;
  }
}

/** Assigns the comments to the entries that `texts` has by their keys or indices. */
function placeComments(
  comments: ContainerComments | undefined,
  texts: ReadonlyMap<unknown, string>,
  elements: readonly unknown[] | undefined
): { entries: Entry[]; tail: readonly string[] } {
  if (!comments) {
    return { entries: Array.from(texts.values(), (text) => ({ comments: undefined, detached: [], text })), tail: [] };
  }

  const { entries, parsed, tail } = comments;
  const indices = elements && matchElements(parsed, elements);
  const placed = new Map<unknown, Omit<Entry, 'text'>>();
  let detached: string[] = [];
  for (const [i, key] of parsed.entries()) {
    const entry = entries.get(indices ? i : key);
    if (entry) pushAll(detached, entry.detached);
    const place = indices ? indices.get(i) : key;
    if ((!entry && detached.length === 0) || !texts.has(place)) continue;
    placed.set(place, { comments: entry, detached });
    detached = [];
  }
  return {
    entries: Array.from(texts, ([place, text]) => ({ comments: undefined, detached: [], ...placed.get(place), text })),
    tail: [...detached, ...tail],
  };
}

/**
 * Maps the indices of parsed elements to the current ones. In a changed array, only elements that are and were unique
 * have any, since nothing tells which of several equal ones the comments belong to.
 */
function matchElements(parsed: readonly unknown[], current: readonly unknown[]): Map<number, number> {
  if (parsed.length === current.length && parsed.every((element, i) => Object.is(element, current[i]))) {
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

function writeLines(entries: readonly Entry[], tail: readonly string[], indent: string): string[] {
  const lines: string[] = [];
  const addComments = (comments: readonly string[]): void => {
    for (const comment of comments) {
      if (comment !== '') lines.push(indent + indentComment(comment, indent));
      else if (lines.length > 0 && lines.at(-1) !== '') lines.push('');
    }
  };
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

function hasToJson(value: object): value is { toJSON: (key: string) => unknown } {
  return typeof (value as { toJSON?: unknown }).toJSON === 'function';
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}
