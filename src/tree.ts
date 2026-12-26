import type { JsoncPath } from './document.js';
import { createError } from './error.js';
import type { JsoncParseError } from './error.js';
import {
  ASTERISK,
  BACKSLASH,
  BYTE_ORDER_MARK,
  CLOSING_BRACE,
  CLOSING_BRACKET,
  COLON,
  COMMA,
  findCommentEnd,
  isWhitespace,
  MAX_DEPTH,
  OPENING_BRACE,
  OPENING_BRACKET,
  QUOTE,
  readKey,
  skipWhitespace,
  SLASH,
  SPACE,
} from './text.js';

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const LITERAL = /true|false|null/y;
const ESCAPE = /\\(?:["\\/bfnrt]|u[\dA-Fa-f]{4})/y;
const NO_ENTRIES: readonly Node[] = [];

export interface ParseOptions {
  /** Accepts a comma after the last element or property. Defaults to `true`. */
  allowTrailingComma?: boolean;
  /**
   * Throws if an object has the same key twice. Defaults to `false`: `parse` keeps the last value and `visit` reports every occurrence.
   */
  uniqueKeys?: boolean;
}

/** Receives values in source order. Copy a path to keep it after the callback returns. */
export interface JsoncVisitor {
  onBegin?: (kind: 'array' | 'object', path: JsoncPath, offset: number) => void;
  /** The path includes the decoded key. The quoted source range ends before any colon or value is read. */
  onKey?: (key: string, path: JsoncPath, offset: number, end: number) => void;
  onValue?: (value: string | number | boolean | null, path: JsoncPath, offset: number, end: number) => void;
  onEnd?: (kind: 'array' | 'object', path: JsoncPath, end: number) => void;
}

/**
 * Reads JSONC without retaining a tree. Offsets count UTF-16 code units, and ends are exclusive.
 * Throws on the first syntax error, even if callbacks have already seen part of the input.
 */
export function visit(text: string, visitor: JsoncVisitor, options: ParseOptions = {}): void {
  new Parser(text, options, visitor).read(0);
}

/** The root value, an element of an array, or a property of an object. */
export interface Node {
  kind: 'scalar' | 'object' | 'array';
  /** The offset of the key, or of the value if there is none. */
  start: number;
  /** Whether the key has escape sequences. */
  isKeyEscaped: boolean;
  /** The offset of the value. */
  offset: number;
  /** The end of the value. */
  end: number;
  /** The offset of the comma after the value. */
  comma: number | undefined;
  /** The elements or properties. Always empty for a scalar. */
  entries: readonly Node[];
}

/**
 * Checks the text and returns its value with positions, or undefined if it holds only whitespace and comments.
 *
 * @param depth The number of arrays and objects around the text.
 */
export function parseTree(text: string, options: ParseOptions = {}, depth = 0): Node | undefined {
  return new Parser(text, options).read(depth);
}

/** Moves all that starts or ends behind `offset`, which must be the end of a value. */
export function shift(node: Node, offset: number, distance: number): void {
  if (node.start >= offset) node.start += distance;
  if (node.offset >= offset) node.offset += distance;
  if (node.end > offset) node.end += distance;
  if (node.comma !== undefined && node.comma >= offset) node.comma += distance;
  for (const entry of node.entries) {
    if ((entry.comma ?? entry.end) >= offset) shift(entry, offset, distance);
  }
}

/** Creates a function that finds the properties with a key, without reading the keys that have no escape sequences. */
export function createKeyMatcher(text: string, key: string): (property: Node) => boolean {
  const hasQuote = key.includes('"');
  return ({ isKeyEscaped, start }) => {
    if (isKeyEscaped) return readKey(text, start) === key;
    if (hasQuote || text.codePointAt(start + key.length + 1) !== QUOTE) return false;
    // Backward, since similar keys mostly differ at the end. This is several times as fast as `startsWith` in V8.
    let i = key.length - 1;
    while (i >= 0 && text.codePointAt(start + i + 1) === key.codePointAt(i)) i--;
    return i < 0;
  };
}

/** A matched number or literal can still be a prefix, such as the 2 in an unfinished 2e. */
function endsToken(text: string, end: number): boolean {
  const code = text.codePointAt(end);
  if (code === SLASH) {
    const next = text.codePointAt(end + 1);
    return next === SLASH || next === ASTERISK;
  }
  return (
    code === undefined || isWhitespace(code) || code === COMMA || code === CLOSING_BRACE || code === CLOSING_BRACKET
  );
}

class Parser {
  readonly #text: string;
  readonly #allowTrailingComma: boolean;
  readonly #uniqueKeys: boolean;
  readonly #visitor: JsoncVisitor | undefined;
  readonly #path: (string | number)[] = [];
  #position: number;

  constructor(text: string, { allowTrailingComma = true, uniqueKeys = false }: ParseOptions, visitor?: JsoncVisitor) {
    this.#visitor = visitor;
    this.#text = text;
    this.#allowTrailingComma = allowTrailingComma;
    this.#uniqueKeys = uniqueKeys;
    this.#position = text.codePointAt(0) === BYTE_ORDER_MARK ? 1 : 0;
  }

  read(depth: number): Node | undefined {
    this.#skipTrivia();
    if (!this.#visitor && this.#position === this.#text.length) return undefined;
    const root = this.#readValue(this.#position, false, depth + 1);
    this.#skipTrivia();
    if (this.#position < this.#text.length) throw this.#unexpected('the end of the text');
    return root;
  }

  #readValue(start: number, isKeyEscaped: boolean, depth: number): Node | undefined {
    const offset = this.#position;
    const code = this.#text.codePointAt(offset);
    let kind: Node['kind'] = 'scalar';
    let entries = NO_ENTRIES;
    if (code === OPENING_BRACE) {
      kind = 'object';
      entries = this.#readEntries(kind, CLOSING_BRACE, depth);
    } else if (code === OPENING_BRACKET) {
      kind = 'array';
      entries = this.#readEntries(kind, CLOSING_BRACKET, depth);
    } else if (code === QUOTE) {
      this.#skipString();
    } else {
      this.#skipNumberOrLiteral();
    }
    if (!this.#visitor) return { kind, start, isKeyEscaped, offset, end: this.#position, comma: undefined, entries };

    if (kind !== 'scalar') {
      this.#visitor.onEnd?.(kind, this.#path, this.#position);
    } else if (code === QUOTE || endsToken(this.#text, this.#position)) {
      this.#visitor.onValue?.(JSON.parse(this.#text.slice(offset, this.#position)), this.#path, offset, this.#position);
    }
    return undefined;
  }

  #readEntry(kind: 'object' | 'array', keys: Set<string> | undefined, index: number, depth: number): Node | undefined {
    const start = this.#position;
    const isKeyEscaped = kind === 'object' && this.#readKey(keys);
    if (this.#visitor && kind === 'array') this.#path.push(index);
    const entry = this.#readValue(start, isKeyEscaped, depth);
    if (this.#visitor) this.#path.pop();
    return entry;
  }

  // code-gauge-allow functionCognitiveComplexity -- arrays and objects share one loop.
  #readEntries(kind: 'object' | 'array', closingCode: number, depth: number): readonly Node[] {
    if (depth > MAX_DEPTH) throw createError(this.#text, this.#position, `Nested more than ${MAX_DEPTH} levels deep`);

    this.#visitor?.onBegin?.(kind, this.#path, this.#position);
    let index = 0;
    const entries: Node[] | undefined = this.#visitor ? undefined : [];
    const keys = this.#uniqueKeys && kind === 'object' ? new Set<string>() : undefined;
    this.#position++;
    this.#skipTrivia();
    while (this.#text.codePointAt(this.#position) !== closingCode) {
      const entry = this.#readEntry(kind, keys, index++, depth + 1);
      if (entry) entries?.push(entry);
      this.#skipTrivia();
      if (this.#text.codePointAt(this.#position) === closingCode) break;
      if (this.#text.codePointAt(this.#position) !== COMMA) {
        throw this.#unexpected(`"," or ${kind === 'object' ? '"}"' : '"]"'}`);
      }

      const comma = this.#position++;
      if (entry) entry.comma = comma;
      this.#skipTrivia();
      if (!this.#allowTrailingComma && this.#text.codePointAt(this.#position) === closingCode) {
        throw createError(this.#text, comma, 'Unexpected trailing comma');
      }
    }
    this.#position++;
    return entries ?? NO_ENTRIES;
  }

  /** Returns whether the key has escape sequences. */
  #readKey(keys: Set<string> | undefined): boolean {
    if (this.#text.codePointAt(this.#position) !== QUOTE) throw this.#unexpected('a double-quoted key');
    const offset = this.#position;
    const isEscaped = this.#skipString();
    if (keys || this.#visitor) {
      const key = readKey(this.#text, offset, this.#position);
      if (keys?.has(key)) throw createError(this.#text, offset, `Duplicate key ${JSON.stringify(key)}`);
      keys?.add(key);
      if (this.#visitor) {
        this.#path.push(key);
        this.#visitor.onKey?.(key, this.#path, offset, this.#position);
      }
    }
    this.#skipTrivia();
    if (this.#text.codePointAt(this.#position) !== COLON) throw this.#unexpected('":"');
    this.#position++;
    this.#skipTrivia();
    return isEscaped;
  }

  /** Returns whether the string has escape sequences. */
  #skipString(): boolean {
    const start = this.#position;
    let position = start + 1;
    let hasEscape = false;
    for (;;) {
      const code = this.#text.codePointAt(position);
      if (code === QUOTE) break;
      if (code === undefined) throw createError(this.#text, start, 'Unterminated string');
      if (code < SPACE) throw createError(this.#text, position, 'Unescaped control character in a string');
      if (code === BACKSLASH) {
        ESCAPE.lastIndex = position;
        if (!ESCAPE.test(this.#text)) throw createError(this.#text, position, 'Invalid escape sequence');
        position = ESCAPE.lastIndex;
        hasEscape = true;
      } else {
        position++;
      }
    }
    this.#position = position + 1;
    return hasEscape;
  }

  #skipNumberOrLiteral(): void {
    for (const pattern of [NUMBER, LITERAL]) {
      pattern.lastIndex = this.#position;
      if (!pattern.test(this.#text)) continue;
      this.#position = pattern.lastIndex;
      return;
    }
    throw this.#unexpected('a value');
  }

  #skipTrivia(): void {
    for (;;) {
      this.#position = skipWhitespace(this.#text, this.#position);
      if (this.#text.codePointAt(this.#position) !== SLASH) return;
      const end = findCommentEnd(this.#text, this.#position);
      if (end === undefined) throw this.#unexpected('a comment');
      if (end === -1) throw createError(this.#text, this.#position, 'Unterminated comment');
      this.#position = end;
    }
  }

  #unexpected(expected: string): JsoncParseError {
    const code = this.#text.codePointAt(this.#position);
    const found = code === undefined ? 'the text ended' : `found ${JSON.stringify(String.fromCodePoint(code))}`;
    return createError(this.#text, this.#position, `Expected ${expected} but ${found}`);
  }
}
