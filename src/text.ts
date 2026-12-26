export const TAB = 0x09;
export const LF = 0x0a;
export const CR = 0x0d;
export const SPACE = 0x20;
export const QUOTE = 0x22;
export const ASTERISK = 0x2a;
export const COMMA = 0x2c;
export const SLASH = 0x2f;
export const COLON = 0x3a;
export const OPENING_BRACKET = 0x5b;
export const BACKSLASH = 0x5c;
export const CLOSING_BRACKET = 0x5d;
export const OPENING_BRACE = 0x7b;
export const CLOSING_BRACE = 0x7d;
export const BYTE_ORDER_MARK = 0xfe_ff;

/** A fixed limit fails the same way everywhere, while the size of the call stack depends on the runtime and the caller. */
export const MAX_DEPTH = 1000;

/** The half-open range `[offset, end)` of the text. */
export interface TextRange {
  offset: number;
  end: number;
}

/** Expects well-formed text, and a range that starts and ends with a value or the text. */
export function findComments(text: string, offset = 0, end = text.length): TextRange[] {
  const comments: TextRange[] = [];
  let position = offset;
  while (position < end) {
    const code = text.codePointAt(position);
    if (code === QUOTE) {
      position = findStringEnd(text, position);
    } else if (code === SLASH) {
      const commentEnd = findCommentEnd(text, position) as number;
      comments.push({ offset: position, end: commentEnd });
      position = commentEnd;
    } else {
      position++;
    }
  }
  return comments;
}

export function skipWhitespace(text: string, start: number): number {
  let position = start;
  while (isWhitespace(text.codePointAt(position))) position++;
  return position;
}

export function skipWhitespaceBackward(text: string, end: number): number {
  let position = end;
  while (position > 0 && isWhitespace(text.codePointAt(position - 1))) position--;
  return position;
}

export function isWhitespace(code: number | undefined): boolean {
  return code === SPACE || code === LF || code === CR || code === TAB;
}

/** Returns the end of the string that starts at `start`, or -1 if it is unterminated. */
export function findStringEnd(text: string, start: number): number {
  let position = start + 1;
  for (;;) {
    const code = text.codePointAt(position);
    if (code === QUOTE) return position + 1;
    if (code === undefined) return -1;
    position += code === BACKSLASH ? 2 : 1;
  }
}

/** Reads the key that starts at `start` as a new string, since a part of the text would keep all of it in memory. */
export function readKey(text: string, start: number, end = findStringEnd(text, start)): string {
  return JSON.parse(text.slice(start, end)) as string;
}

/** Returns the key as written, with its quotes. */
export function readKeyText(text: string, start: number): string {
  return text.slice(start, findStringEnd(text, start));
}

/** Returns undefined if no comment starts at `start`, or -1 if the comment is unterminated. */
export function findCommentEnd(text: string, start: number): number | undefined {
  const code = text.codePointAt(start + 1);
  if (code === ASTERISK) {
    const closing = text.indexOf('*/', start + 2);
    return closing === -1 ? -1 : closing + 2;
  }
  if (code !== SLASH) return undefined;
  let position = start + 2;
  while (position < text.length && !isLineBreak(text.codePointAt(position))) position++;
  return position;
}

export function isLineBreak(code: number | undefined): boolean {
  return code === LF || code === CR;
}

export function isBlank(character: string): boolean {
  return character === ' ' || character === '\t';
}

/** Spreading many items into a call of `push` would overflow the call stack. */
export function pushAll<Item>(target: Item[], items: readonly Item[]): void {
  for (const item of items) target.push(item);
}
