import { findCommentEnd, isBlank, isLineBreak, skipWhitespace } from './text.js';
import type { Node } from './tree.js';

/** How the text is written, so that new values look like the existing ones. */
export interface Format {
  lineBreak: string;
  indentUnit: string;
  /** Whether a space follows colons, and commas within a line. */
  isSpaced: boolean;
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Reads the format from the first entries that show it. The defaults are those of most formatters. */
// code-gauge-allow functionCognitiveComplexity -- one traversal finds both properties.
export function detectFormat(text: string, root: Node | undefined, getLineIndent: (offset: number) => string): Format {
  let indentUnit: string | undefined;
  let isSpaced: boolean | undefined;
  const nodes = root ? [root] : [];
  while (nodes.length > 0 && (indentUnit === undefined || isSpaced === undefined)) {
    const node = nodes.pop() as Node;
    if (node.kind === 'scalar') continue;

    const outerIndent = getLineIndent(node.offset);
    let gapStart = node.offset + 1;
    for (const { comma, offset, start } of node.entries) {
      const indent = getIndent(getPlace(text.slice(gapStart, start)));
      gapStart = (comma ?? start) + 1;
      if (indent?.startsWith(outerIndent)) indentUnit ??= indent.slice(outerIndent.length);
      isSpaced ??= hasSpaceBefore(text, offset);
      if (indentUnit !== undefined && isSpaced !== undefined) break;
    }
    for (let i = node.entries.length - 1; i >= 0; i--) nodes.push(node.entries[i] as Node);
  }
  return {
    lineBreak: /\r\n|\r|\n/.exec(text)?.[0] ?? '\n',
    indentUnit: indentUnit ?? '  ',
    isSpaced: isSpaced ?? true,
  };
}

/**
 * Creates a function that returns the indentation of the line that an offset is in. It remembers the last line, because
 * many entries may share a long one.
 */
export function createIndentReader(text: string): (offset: number) => string {
  const textStart = text.startsWith('\uFEFF') ? 1 : 0;
  let start = 0;
  let end = -1;
  let indent = '';
  return (offset) => {
    if (offset < start || offset > end) {
      start = offset;
      while (start > textStart && !isLineBreak(text.codePointAt(start - 1))) start--;
      end = offset;
      while (end < text.length && !isLineBreak(text.codePointAt(end))) end++;
      let indentEnd = start;
      while (isBlank(text.charAt(indentEnd))) indentEnd++;
      indent = text.slice(start, indentEnd);
    }
    return indent;
  };
}

/**
 * Returns the whitespace that puts another entry where the one behind `gap` is: the start of its line, or else the space
 * before it.
 */
export function getPlace(gap: string): string {
  let whitespaceEnd = skipWhitespace(gap, 0);
  let place = gap.slice(0, whitespaceEnd);
  while (whitespaceEnd < gap.length) {
    const commentEnd = findCommentEnd(gap, whitespaceEnd) as number;
    whitespaceEnd = skipWhitespace(gap, commentEnd);
    const whitespace = gap.slice(commentEnd, whitespaceEnd);
    if (/[\r\n]/.test(whitespace)) place = whitespace;
  }
  return /(?:\r\n|\r|\n)[\t ]*$/.exec(place)?.[0] ?? place;
}

/** Returns the indentation in the result of `getPlace`, or undefined if it does not start a line. */
export function getIndent(place: string): string | undefined {
  return /^[\r\n]+([\t ]*)$/.exec(place)?.[1];
}

/** Whether blanks separate a value from the colon or comma before it, or undefined if anything else does. */
function hasSpaceBefore(text: string, offset: number): boolean | undefined {
  let start = offset;
  while (start > 0 && isBlank(text.charAt(start - 1))) start--;
  return /[,:]/.test(text.charAt(start - 1)) ? start < offset : undefined;
}

/** Writes the value in one line, or with each entry in its own line if the `indent` of the first line is given. */
export function stringify(value: JsonValue, format: Format, indent?: string): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);

  const isArray = Array.isArray(value);
  const innerIndent = indent === undefined ? undefined : indent + format.indentUnit;
  const entries = isArray
    ? value.map((element) => stringify(element, format, innerIndent))
    : Object.entries(value).map(([key, property]) => stringifyProperty(key, property, format, innerIndent));
  const [opening, closing] = isArray ? '[]' : '{}';
  if (entries.length === 0) return `${opening}${closing}`;
  if (innerIndent === undefined) {
    const padding = isArray ? '' : getSpace(format);
    return `${opening}${padding}${entries.join(`,${getSpace(format)}`)}${padding}${closing}`;
  }
  const separator = format.lineBreak + innerIndent;
  return `${opening}${separator}${entries.join(`,${separator}`)}${format.lineBreak}${indent}${closing}`;
}

export function stringifyProperty(key: string, value: JsonValue, format: Format, indent?: string): string {
  return `${JSON.stringify(key)}:${getSpace(format)}${stringify(value, format, indent)}`;
}

/**
 * Converts a value to what `JSON.stringify` writes for it as the property `key`, or undefined if that is nothing.
 *
 * @throws {TypeError} if a number is not finite.
 */
export function toJsonValue(value: unknown, key = ''): JsonValue | undefined {
  const json = JSON.stringify({ [key]: value }, (_, nested: unknown) => {
    if (typeof nested === 'number') assertFinite(nested);
    return nested;
  });
  return Object.values(JSON.parse(json) as Record<string, JsonValue>)[0];
}

/** @throws {TypeError} if the number has no JSON. `JSON.stringify` would write `null` instead. */
export function assertFinite(value: number): void {
  if (!Number.isFinite(value)) throw new TypeError(`Cannot write ${value} in JSON.`);
}

export function getSpace(format: Format): string {
  return format.isSpaced ? ' ' : '';
}
