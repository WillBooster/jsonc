import { BYTE_ORDER_MARK, CR, LF } from './text.js';

/** Thrown when the text is not valid JSONC under the given options. */
export class JsoncParseError extends Error {
  override readonly name = 'JsoncParseError';
  /** 0-based index in the text, in UTF-16 code units. */
  readonly offset: number;
  /** 1-based line. LF, CRLF, and CR end a line. */
  readonly line: number;
  /** 1-based position in the line, in UTF-16 code units. A byte order mark does not count. */
  readonly column: number;

  constructor(message: string, offset: number, line: number, column: number) {
    super(`${message} (line ${line}, column ${column})`);
    this.offset = offset;
    this.line = line;
    this.column = column;
  }
}

export function createError(text: string, offset: number, message: string): JsoncParseError {
  let line = 1;
  let lineStart = text.codePointAt(0) === BYTE_ORDER_MARK ? 1 : 0;
  for (let i = lineStart; i < offset; i++) {
    const code = text.codePointAt(i);
    if (code === LF || (code === CR && text.codePointAt(i + 1) !== LF)) {
      line++;
      lineStart = i + 1;
    }
  }
  return new JsoncParseError(message, offset, line, offset - lineStart + 1);
}
