import {
  ASTERISK,
  BYTE_ORDER_MARK,
  CLOSING_BRACE,
  CLOSING_BRACKET,
  COLON,
  COMMA,
  findCommentEnd,
  findStringEnd,
  isBlank,
  isLineBreak,
  MAX_DEPTH,
  OPENING_BRACE,
  OPENING_BRACKET,
  pushAll,
  QUOTE,
  skipWhitespace,
  skipWhitespaceBackward,
  SLASH,
} from './text.js';

/** The comments of an element or property. In `detached` and `before`, an empty string is a blank line. */
export interface EntryComments {
  /** Lines between the previous entry and a blank line above this one. */
  detached: string[];
  /** Lines directly above. */
  before: string[];
  /** Block comments in front of the entry in its line. */
  inline: string[];
  /** Comments behind the entry in its line. Only the last one may be a line comment. */
  after: string[];
}

/** An array or object that has comments itself or around it, or the whole text, which is like an array of one element. */
export interface CommentedContainer {
  isObject: boolean;
  parent: CommentedContainer | undefined;
  /** The number of keys of an object, where duplicates count too. */
  keyCount: number;
  /** The place in the parent, as in `entries`. */
  place: number;
  /** Comments behind the opening bracket in its line. */
  header: string[];
  /** Lines above the first entry that a blank line separates from it, or all lines if there is no entry. An empty string is a blank line. */
  head: string[];
  /** The keys are indices of elements, or offsets of the keys of properties. */
  entries: Map<number, EntryComments>;
  /** Lines behind the last entry. An empty string is a blank line. */
  tail: string[];
}

export interface ScanResult {
  /** The text without comments and trailing commas. Undefined if the text is known to be malformed. */
  json: string | undefined;
  /** Each container follows its parent. */
  commented: CommentedContainer[];
}

interface Comment {
  text: string;
  /** The number of line breaks before it: 0, 1, or 2 for more. */
  breaks: number;
}

interface Trivia {
  comments: Comment[];
  /** The number of line breaks behind the last comment: 0, 1, or 2 for more. */
  breaks: number;
  end: number;
}

/**
 * Reduces the text to JSON and collects its comments. It does not check the syntax: `json` is well-formed only if the
 * text is.
 */
export function scan(text: string, allowTrailingComma: boolean): ScanResult {
  const scanner = new Scanner(text, allowTrailingComma);
  return { json: scanner.read(), commented: scanner.commented };
}

/** Adds a comment behind an entry. After a line comment, it becomes a part of that, or goes above if it has lines. */
export function addAfter({ after, before }: EntryComments, comment: string): void {
  const last = after.at(-1);
  if (!last?.startsWith('//')) after.push(comment);
  else if (comment.includes('\n')) before.push(comment);
  else after[after.length - 1] = `${last} ${comment}`;
}

export function createEntryComments(): EntryComments {
  return { detached: [], before: [], inline: [], after: [] };
}

class Scanner {
  readonly commented: CommentedContainer[] = [];
  readonly #text: string;
  readonly #allowTrailingComma: boolean;
  readonly #start: number;
  readonly #pieces: string[] = [];
  #pieceStart: number;
  // The state of each open container by its depth, where 0 stands for the whole text.
  readonly #openings: number[] = [OPENING_BRACKET];
  readonly #indices: number[] = [0];
  readonly #keyOffsets: number[] = [0];
  readonly #keyCounts: number[] = [0];
  readonly #commentedByDepth: (CommentedContainer | undefined)[] = [undefined];
  #depth = 0;
  #expectsKey = false;
  /** The indentation of the line that the scanned gap started in, or that the last comment started. */
  #indent: string | undefined;

  constructor(text: string, allowTrailingComma: boolean) {
    this.#text = text;
    this.#allowTrailingComma = allowTrailingComma;
    this.#start = text.codePointAt(0) === BYTE_ORDER_MARK ? 1 : 0;
    this.#pieceStart = this.#start;
  }

  // code-gauge-allow functionCognitiveComplexity -- calls per token would slow down the loop.
  // code-gauge-allow functionNcss -- calls per token would slow down the loop.
  read(): string | undefined {
    const text = this.#text;
    let gapEnd = -1;
    let position = this.#start;
    while (position < text.length) {
      const code = text.codePointAt(position) as number;
      switch (code) {
        case QUOTE: {
          if (this.#expectsKey) {
            this.#keyOffsets[this.#depth] = position;
            (this.#keyCounts[this.#depth] as number)++;
            this.#expectsKey = false;
          }
          position = findStringEnd(text, position);
          if (position === -1) return undefined;
          continue;
        }
        case OPENING_BRACE:
        case OPENING_BRACKET: {
          if (++this.#depth > MAX_DEPTH) return undefined;
          this.#openings[this.#depth] = code;
          this.#indices[this.#depth] = 0;
          this.#keyCounts[this.#depth] = 0;
          this.#commentedByDepth[this.#depth] = undefined;
          this.#expectsKey = true;
          break;
        }
        case CLOSING_BRACE:
        case CLOSING_BRACKET: {
          if (position !== gapEnd) this.#dropTrailingComma(position);
          const container = this.#commentedByDepth[this.#depth];
          if (container) container.keyCount = this.#keyCounts[this.#depth] as number;
          if (--this.#depth < 0) return undefined;
          break;
        }
        case COMMA: {
          this.#passComma();
          break;
        }
        case SLASH: {
          position = this.#readGap(position);
          if (position === -1) return undefined;
          gapEnd = position;
          continue;
        }
      }
      position++;
    }
    if (this.#pieceStart === 0) return text;
    this.#pieces.push(text.slice(this.#pieceStart));
    return this.#pieces.join(' ');
  }

  #passComma(): void {
    (this.#indices[this.#depth] as number)++;
    this.#expectsKey = true;
  }

  /** Reads all between two tokens, given its first comment. Returns its end, or -1 if the text is malformed. */
  // code-gauge-allow functionCognitiveComplexity -- the tokens on both sides decide together where comments belong.
  #readGap(commentStart: number): number {
    const start = skipWhitespaceBackward(this.#text, commentStart);
    const previous = start > this.#start ? this.#text.codePointAt(start - 1) : undefined;
    this.#indent = undefined;
    const trivia = this.#readTrivia(start);
    if (!trivia) return -1;

    const isFirst = previous === undefined || isOpening(previous);
    const next = this.#text.codePointAt(trivia.end);
    const place = this.#getPlace(this.#depth);
    if (previous === COLON || next === COLON) {
      const entry = this.#getEntry(place);
      for (const { text } of trivia.comments) (isInline(text) ? entry.inline : entry.before).push(text);
    } else if (next === COMMA) {
      return isFirst || previous === COMMA ? -1 : this.#readGapAroundComma(start, trivia, place);
    } else if (previous === COMMA) {
      this.#placeComments([], trivia, this.#getPlace(this.#depth, -1));
      if (isClosing(next) && this.#isDroppable(start - 1)) {
        this.#drop(start - 1, trivia.end);
        return trivia.end;
      }
    } else {
      this.#placeComments([], trivia, isFirst ? undefined : place);
    }
    this.#drop(start, trivia.end);
    return trivia.end;
  }

  #readGapAroundComma(start: number, { comments, end: comma }: Trivia, place: number): number {
    for (const { text } of takeSameLine(comments)) addAfter(this.#getEntry(place), text);
    this.#passComma();
    const trivia = this.#readTrivia(comma + 1);
    if (!trivia) return -1;

    this.#placeComments(comments, trivia, place);
    const isDropped = this.#allowTrailingComma && isClosing(this.#text.codePointAt(trivia.end));
    this.#drop(start, comma);
    this.#drop(isDropped ? comma : comma + 1, trivia.end);
    return trivia.end;
  }

  /**
   * @param comments Those before the comma that do not belong to the previous entry.
   * @param previousPlace The place of the entry before the gap. Undefined if there is none.
   */
  // code-gauge-allow functionCognitiveComplexity -- the tokens on both sides decide together where comments belong.
  // code-gauge-allow functionNcss -- the tokens on both sides decide together where comments belong.
  #placeComments(comments: Comment[], trivia: Trivia, previousPlace: number | undefined): void {
    const next = this.#text.codePointAt(trivia.end);
    const isLast = next === undefined || isClosing(next);
    const sameLine = takeSameLine(trivia.comments);
    const sharesLineWithNext = !isLast && trivia.comments.length === 0 && trivia.breaks === 0;
    if (sharesLineWithNext || (previousPlace === undefined && this.#depth === 0)) {
      pushAll(comments, sameLine);
    } else if (previousPlace === undefined) {
      const { header } = this.#getContainer(this.#depth);
      for (const { text } of sameLine) header.push(text);
    } else {
      for (const { text } of sameLine) addAfter(this.#getEntry(previousPlace), text);
    }
    pushAll(comments, trivia.comments);

    if (comments.length === 0) return;
    if (isLast && previousPlace === undefined) {
      // They stay above entries that are added later.
      pushAll(this.#getContainer(this.#depth).head, [...toLines(comments), '']);
    } else if (isLast) {
      pushAll(this.#getContainer(this.#depth).tail, toLines(comments));
    } else {
      const isProperty = this.#openings[this.#depth] === OPENING_BRACE;
      const place = isProperty ? trivia.end : this.#getPlace(this.#depth);
      const { before, detached, inline } = splitComments(comments, trivia.breaks);
      if (previousPlace === undefined) pushAll(this.#getContainer(this.#depth).head, detached);
      else pushAll(this.#getEntry(place).detached, detached);
      if (before.length + inline.length === 0) return;
      pushAll(this.#getEntry(place).before, before);
      pushAll(this.#getEntry(place).inline, inline);
    }
  }

  #readTrivia(start: number): Trivia | undefined {
    const comments: Comment[] = [];
    let position = start;
    for (;;) {
      const offset = skipWhitespace(this.#text, position);
      const breaks = this.#countLineBreaks(position, offset);
      if (this.#text.codePointAt(offset) !== SLASH) return { comments, breaks, end: offset };
      if (breaks > 0) this.#indent = this.#getIndent(offset);
      position = findCommentEnd(this.#text, offset) ?? -1;
      if (position === -1) return undefined;
      comments.push({ text: this.#readComment(offset, position), breaks });
    }
  }

  /** Returns the comment with LF as line breaks, and without the indentation of its first line in the others. */
  #readComment(start: number, end: number): string {
    const comment = this.#text.slice(start, end);
    if (this.#text.codePointAt(start + 1) !== ASTERISK) return comment.trimEnd();
    const [firstLine, ...lines] = comment.split(/\r\n|\r|\n/);
    if (lines.length === 0) return comment;
    this.#indent ??= this.#getIndent(start);
    const indent = this.#indent;
    return [firstLine, ...lines.map((line) => line.slice(countCommonCharacters(line, indent)))].join('\n');
  }

  #getIndent(offset: number): string {
    let lineStart = offset;
    while (lineStart > this.#start && !isLineBreak(this.#text.codePointAt(lineStart - 1))) lineStart--;
    let end = lineStart;
    while (isBlank(this.#text.charAt(end))) end++;
    return this.#text.slice(lineStart, end);
  }

  #countLineBreaks(start: number, end: number): number {
    let count = 0;
    for (let i = start; i < end && count < 2; i++) {
      if (!isLineBreak(this.#text.codePointAt(i))) continue;
      if (this.#text.startsWith('\r\n', i)) i++;
      count++;
    }
    return count;
  }

  #dropTrailingComma(closing: number): void {
    const comma = skipWhitespaceBackward(this.#text, closing) - 1;
    if (this.#text.codePointAt(comma) === COMMA && this.#isDroppable(comma)) this.#drop(comma, comma + 1);
  }

  /** Whether a comma before a closing bracket is allowed and follows a value. */
  #isDroppable(comma: number): boolean {
    if (!this.#allowTrailingComma) return false;
    const previous = this.#text.codePointAt(skipWhitespaceBackward(this.#text, comma) - 1) as number;
    return !isOpening(previous) && previous !== COMMA && previous !== COLON;
  }

  #drop(start: number, end: number): void {
    this.#pieces.push(this.#text.slice(this.#pieceStart, start));
    this.#pieceStart = end;
  }

  #getEntry(place: number): EntryComments {
    const { entries } = this.#getContainer(this.#depth);
    let entry = entries.get(place);
    if (!entry) entries.set(place, (entry = createEntryComments()));
    return entry;
  }

  #getContainer(depth: number): CommentedContainer {
    const existing = this.#commentedByDepth[depth];
    if (existing) return existing;
    const container: CommentedContainer = {
      isObject: this.#openings[depth] === OPENING_BRACE,
      parent: depth > 0 ? this.#getContainer(depth - 1) : undefined,
      keyCount: 0,
      place: depth > 0 ? this.#getPlace(depth - 1) : 0,
      header: [],
      head: [],
      entries: new Map(),
      tail: [],
    };
    this.#commentedByDepth[depth] = container;
    this.commented.push(container);
    return container;
  }

  /** Returns the place of the last entry whose start was passed, or of the one before a comma that was passed. */
  #getPlace(depth: number, indexOffset = 0): number {
    return this.#openings[depth] === OPENING_BRACE
      ? (this.#keyOffsets[depth] as number)
      : (this.#indices[depth] as number) + indexOffset;
  }
}

/** Splits the comments between an entry and what precedes it. */
function splitComments(comments: readonly Comment[], breaks: number): Omit<EntryComments, 'after'> {
  let inlineStart = comments.length;
  let breaksBeforeEntry = breaks;
  while (inlineStart > 0 && breaksBeforeEntry === 0) {
    const { breaks: breaksBefore, text } = comments[inlineStart - 1] as Comment;
    if (!isInline(text)) break;
    breaksBeforeEntry = breaksBefore;
    inlineStart--;
  }
  const lines = toLines(comments.slice(0, inlineStart));
  if (breaksBeforeEntry > 1) lines.push('');
  // A blank line before the first comment separates nothing.
  const detachedEnd = lines.lastIndexOf('') + 1;
  const detached = detachedEnd > 1 ? lines.splice(0, detachedEnd) : [];
  return { detached, before: lines, inline: comments.slice(inlineStart).map(({ text }) => text) };
}

function toLines(comments: readonly Comment[]): string[] {
  return comments.flatMap(({ breaks, text }) => (breaks > 1 ? ['', text] : [text]));
}

/** Removes the comments before the first line break from the list and returns them. */
function takeSameLine(comments: Comment[]): Comment[] {
  const end = comments.findIndex(({ breaks }) => breaks > 0);
  return comments.splice(0, end === -1 ? comments.length : end);
}

function isInline(comment: string): boolean {
  return comment.startsWith('/*') && !comment.includes('\n');
}

function isOpening(code: number): boolean {
  return code === OPENING_BRACE || code === OPENING_BRACKET;
}

function isClosing(code: number | undefined): boolean {
  return code === CLOSING_BRACE || code === CLOSING_BRACKET;
}

function countCommonCharacters(left: string, right: string): number {
  let count = 0;
  while (count < right.length && left[count] === right[count]) count++;
  return count;
}
