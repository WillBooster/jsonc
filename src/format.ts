import type { Node } from './parse.js';
import { findCommentEnd, skipWhitespace } from './parse.js';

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
    for (const { comma, offset, value } of node.entries) {
      const indent = getIndent(getPlace(text.slice(gapStart, offset)));
      gapStart = (comma ?? offset) + 1;
      if (indent?.startsWith(outerIndent)) indentUnit ??= indent.slice(outerIndent.length);
      isSpaced ??= hasSpaceBefore(text, value.offset);
      if (indentUnit !== undefined && isSpaced !== undefined) break;
    }
    for (let i = node.entries.length - 1; i >= 0; i--) nodes.push((node.entries[i] as { value: Node }).value);
  }
  return {
    lineBreak: /\r\n|\r|\n/.exec(text)?.[0] ?? '\n',
    indentUnit: indentUnit ?? '  ',
    isSpaced: isSpaced ?? true,
  };
}

/** Creates a function that returns the indentation of the line that an offset is in. */
export function createIndentReader(text: string): (offset: number) => string {
  let lines: { start: number; indent: string }[] | undefined;
  return (offset) => {
    // Looking behind also finds the start of a line that follows an empty one.
    lines ??= Array.from(text.matchAll(/(?<=^\uFEFF?|[\r\n])[\t ]*/g), ({ 0: indent, index }) => ({
      start: index,
      indent,
    }));
    let low = 0;
    let high = lines.length;
    while (high - low > 1) {
      const middle = (low + high) >>> 1;
      if ((lines[middle] as { start: number }).start <= offset) low = middle;
      else high = middle;
    }
    return lines[low]?.indent ?? '';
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

export function isBlank(character: string): boolean {
  return character === ' ' || character === '\t';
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

export function getSpace(format: Format): string {
  return format.isSpaced ? ' ' : '';
}
