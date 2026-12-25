const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;
const QUOTE = 0x22;
const ASTERISK = 0x2a;
const COMMA = 0x2c;
const SLASH = 0x2f;
const COLON = 0x3a;
const OPENING_BRACKET = 0x5b;
const BACKSLASH = 0x5c;
const CLOSING_BRACKET = 0x5d;
const OPENING_BRACE = 0x7b;
const CLOSING_BRACE = 0x7d;
const BYTE_ORDER_MARK = 0xfe_ff;

/** A fixed limit fails the same way everywhere, while the size of the call stack depends on the runtime and the caller. */
const MAX_DEPTH = 1000;

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const LITERAL = /true|false|null/y;
const ESCAPE = /\\(?:["\\/bfnrt]|u[\dA-Fa-f]{4})/y;

export interface ParseOptions {
  /** Accepts a comma after the last element or property. Defaults to `true`. */
  allowTrailingComma?: boolean;
  /**
   * Throws if an object has the same key twice. Defaults to `false`, which keeps the last value as `JSON.parse` does.
   */
  uniqueKeys?: boolean;
}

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

/** The half-open range `[offset, end)` of the text. */
export interface TextRange {
  offset: number;
  end: number;
}

export interface ScalarNode extends TextRange {
  kind: 'scalar';
  value: string | number | boolean | null;
}

export interface ContainerNode extends TextRange {
  kind: 'object' | 'array';
  entries: Entry[];
}

export type Node = ScalarNode | ContainerNode;

/** An element of an array, or a property of an object, which starts at its key. */
export interface Entry {
  offset: number;
  key: string | undefined;
  value: Node;
  /** The offset of the comma after the value. */
  comma: number | undefined;
}

export interface SyntaxTree {
  /** Undefined if the text holds only whitespace and comments. */
  root: Node | undefined;
  comments: TextRange[];
}

/**
 * Parses JSON that may have comments, trailing commas, and a leading byte order mark.
 *
 * @throws {JsoncParseError} if the text is malformed, holds no value, or is nested more than 1000 levels deep.
 */
export function parse(text: string, options?: ParseOptions): unknown {
  const { root } = parseTree(text, options);
  if (!root) throw createError(text, text.length, 'Expected a value but the text ended');
  return toJs(root);
}

export function parseTree(text: string, options: ParseOptions = {}): SyntaxTree {
  return new Parser(text, options).read();
}

class Parser {
  readonly #text: string;
  readonly #allowTrailingComma: boolean;
  readonly #uniqueKeys: boolean;
  readonly #comments: TextRange[] = [];
  #position: number;

  constructor(text: string, { allowTrailingComma = true, uniqueKeys = false }: ParseOptions) {
    this.#text = text;
    this.#allowTrailingComma = allowTrailingComma;
    this.#uniqueKeys = uniqueKeys;
    this.#position = text.codePointAt(0) === BYTE_ORDER_MARK ? 1 : 0;
  }

  read(): SyntaxTree {
    this.#skipTrivia();
    if (this.#position === this.#text.length) return { root: undefined, comments: this.#comments };
    const root = this.#readValue(1);
    this.#skipTrivia();
    if (this.#position < this.#text.length) throw this.#unexpected('the end of the text');
    return { root, comments: this.#comments };
  }

  #readValue(depth: number): Node {
    const code = this.#text.codePointAt(this.#position);
    if (code === OPENING_BRACE) return this.#readContainer('object', CLOSING_BRACE, depth);
    if (code === OPENING_BRACKET) return this.#readContainer('array', CLOSING_BRACKET, depth);

    const offset = this.#position;
    const value = code === QUOTE ? this.#readString() : this.#readNumberOrLiteral();
    return { kind: 'scalar', offset, end: this.#position, value };
  }

  #readContainer(kind: ContainerNode['kind'], closingCode: number, depth: number): ContainerNode {
    if (depth > MAX_DEPTH) throw createError(this.#text, this.#position, `Nested more than ${MAX_DEPTH} levels deep`);

    const node: ContainerNode = { kind, offset: this.#position, end: this.#position, entries: [] };
    const keys = this.#uniqueKeys && kind === 'object' ? new Set<string>() : undefined;
    const closing = kind === 'object' ? '"}"' : '"]"';
    this.#position++;
    this.#skipTrivia();
    while (this.#text.codePointAt(this.#position) !== closingCode) {
      const previous = node.entries.at(-1);
      if (previous && previous.comma === undefined) throw this.#unexpected(`"," or ${closing}`);

      const offset = this.#position;
      const key = kind === 'object' ? this.#readKey(keys) : undefined;
      const entry: Entry = { offset, key, value: this.#readValue(depth + 1), comma: undefined };
      node.entries.push(entry);
      this.#skipTrivia();
      if (this.#text.codePointAt(this.#position) !== COMMA) continue;

      entry.comma = this.#position++;
      this.#skipTrivia();
      if (!this.#allowTrailingComma && this.#text.codePointAt(this.#position) === closingCode) {
        throw createError(this.#text, entry.comma, 'Unexpected trailing comma');
      }
    }
    node.end = ++this.#position;
    return node;
  }

  #readKey(keys: Set<string> | undefined): string {
    if (this.#text.codePointAt(this.#position) !== QUOTE) throw this.#unexpected('a double-quoted key');
    const offset = this.#position;
    const key = this.#readString();
    if (keys?.has(key)) throw createError(this.#text, offset, `Duplicate key ${JSON.stringify(key)}`);
    keys?.add(key);
    this.#skipTrivia();
    if (this.#text.codePointAt(this.#position) !== COLON) throw this.#unexpected('":"');
    this.#position++;
    this.#skipTrivia();
    return key;
  }

  #readString(): string {
    const start = this.#position++;
    let hasEscape = false;
    for (;;) {
      const code = this.#text.codePointAt(this.#position);
      if (code === QUOTE) break;
      if (code === undefined) throw createError(this.#text, start, 'Unterminated string');
      if (code < SPACE) throw createError(this.#text, this.#position, 'Unescaped control character in a string');
      if (code === BACKSLASH) {
        const escape = this.#match(ESCAPE);
        if (!escape) throw createError(this.#text, this.#position, 'Invalid escape sequence');
        hasEscape = true;
        this.#position += escape.length;
      } else {
        this.#position++;
      }
    }
    this.#position++;
    return hasEscape
      ? (JSON.parse(this.#text.slice(start, this.#position)) as string)
      : this.#text.slice(start + 1, this.#position - 1);
  }

  #readNumberOrLiteral(): number | boolean | null {
    const literal = this.#match(LITERAL);
    const token = literal ?? this.#match(NUMBER);
    if (token === undefined) throw this.#unexpected('a value');
    this.#position += token.length;
    return literal === undefined ? Number(token) : (JSON.parse(literal) as boolean | null);
  }

  #match(pattern: RegExp): string | undefined {
    pattern.lastIndex = this.#position;
    return pattern.exec(this.#text)?.[0];
  }

  #skipTrivia(): void {
    for (;;) {
      this.#position = skipWhitespace(this.#text, this.#position);
      if (this.#text.codePointAt(this.#position) !== SLASH) return;
      const end = findCommentEnd(this.#text, this.#position);
      if (end === undefined) throw this.#unexpected('a comment');
      if (end === -1) throw createError(this.#text, this.#position, 'Unterminated comment');
      this.#comments.push({ offset: this.#position, end });
      this.#position = end;
    }
  }

  #unexpected(expected: string): JsoncParseError {
    const code = this.#text.codePointAt(this.#position);
    const found = code === undefined ? 'the text ended' : `found ${JSON.stringify(String.fromCodePoint(code))}`;
    return createError(this.#text, this.#position, `Expected ${expected} but ${found}`);
  }
}

/** Builds a new value on each call, so that callers may change what they get. */
export function toJs(node: Node): unknown {
  if (node.kind === 'scalar') return node.value;
  if (node.kind === 'array') return node.entries.map(({ value }) => toJs(value));

  const object: Record<string, unknown> = {};
  for (const { key, value } of node.entries as (Entry & { key: string })[]) {
    if (key === '__proto__') {
      // Assignment would call the setter inherited from Object.prototype.
      Object.defineProperty(object, key, { configurable: true, enumerable: true, value: toJs(value), writable: true });
    } else {
      object[key] = toJs(value);
    }
  }
  return object;
}

export function skipWhitespace(text: string, start: number): number {
  let position = start;
  for (; ; position++) {
    const code = text.codePointAt(position);
    if (code !== SPACE && code !== LF && code !== CR && code !== TAB) return position;
  }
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

function createError(text: string, offset: number, message: string): JsoncParseError {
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
