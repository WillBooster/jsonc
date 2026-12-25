import { alignElements } from './align.js';
import type { Format, JsonValue } from './format.js';
import {
  createIndentReader,
  detectFormat,
  getIndent,
  getPlace,
  getSpace,
  stringify,
  stringifyProperty,
} from './format.js';
import { findCommentEnd, readKey, readKeyText, skipWhitespace } from './text.js';
import type { Node } from './tree.js';

/**
 * An entry to write: an existing one with its new text, or a new one with its value. The existing ones are in their
 * original order except for those marked as moved.
 */
type Item =
  | { index: number; body: string; isMoved?: boolean }
  | { index: undefined; isMoved?: undefined; key: string | undefined; value: JsonValue };

/** An existing entry with the whitespace and comments that belong to it. */
interface Chunk {
  /** Blank lines, and comments that a blank line separates from the entry. They stay when the entry is deleted. */
  detached: string;
  /** Whitespace and comments right before the entry. Starts with the line break if the entry starts a line. */
  before: string;
  /** The result of `getPlace` for the entry. */
  place: string;
  /** Comments that follow in the same line, before the comma. */
  beforeComma: string;
  /** What else precedes the comma. Its comments stay when the entry is deleted. */
  loose: string;
  /** Comments that follow in the same line, after the comma if there is one. */
  after: string;
}

const EMPTY_CHUNK: Chunk = { detached: '', before: '', place: '', beforeComma: '', loose: '', after: '' };

interface Layout {
  /** Comments in the line of the opening bracket, if no entry follows in that line. */
  header: string;
  chunks: Chunk[];
  /** Whitespace and comments between the last entry, with its comments, and the closing bracket. */
  tail: string;
}

type Piece = Pick<Chunk, 'before' | 'beforeComma' | 'loose' | 'after'> & { body: string };

/** Creates the texts that replace nodes of one version of a document. */
export class Editor {
  readonly #text: string;
  readonly #getLineIndent: (offset: number) => string;
  readonly #format: Format;

  constructor(text: string, root: Node | undefined) {
    this.#text = text;
    this.#getLineIndent = createIndentReader(text);
    this.#format = detectFormat(text, root, this.#getLineIndent);
  }

  /** Returns the text for a document without a value, whose comments stay above the new value. */
  fillEmptyDocument(lastCommentEnd: number | undefined, value: JsonValue): string {
    const headEnd = lastCommentEnd ?? (this.#text.startsWith('\uFEFF') ? 1 : 0);
    const separator = lastCommentEnd === undefined ? '' : this.#format.lineBreak;
    const head = this.#text.slice(0, headEnd) + separator;
    return head + stringify(value, this.#format, '') + this.#text.slice(headEnd);
  }

  /**
   * Rewrites only the parts of the node that differ from the value.
   *
   * @param isMultiline Whether a new array or object may span lines at this place.
   */
  update(node: Node, value: JsonValue, isMultiline: boolean): string {
    if (node.kind === 'scalar') {
      if (JSON.parse(this.#slice(node)) === value) return this.#slice(node);
    } else if (typeof value === 'object' && value !== null && Array.isArray(value) === (node.kind === 'array')) {
      const items = Array.isArray(value) ? this.#toElements(node, value) : this.#toProperties(node, value);
      return this.#render(node, items, isMultiline);
    }
    return stringify(value, this.#format, isMultiline ? this.#getLineIndent(node.offset) : undefined);
  }

  append(node: Node, key: string | undefined, value: JsonValue, isMultiline: boolean): string {
    const items = node.entries.map((entry, index): Item => ({ index, body: this.#sliceEntry(entry) }));
    return this.#render(node, [...items, { index: undefined, key, value }], isMultiline);
  }

  remove(node: Node, isRemoved: (entry: Node) => boolean): string {
    const items = node.entries.flatMap((entry, index): Item[] =>
      isRemoved(entry) ? [] : [{ index, body: this.#sliceEntry(entry) }]
    );
    return this.#render(node, items, false);
  }

  /** Whether the text of the node contains a line break. */
  spansLines(node: Node): boolean {
    return hasLineBreak(this.#slice(node));
  }

  #toElements(node: Node, values: readonly JsonValue[]): Item[] {
    const sources = alignElements(JSON.parse(this.#toJson(node)) as unknown[], values);
    const spansLines = this.spansLines(node);
    return values.map((value, i): Item => {
      const source = sources[i];
      if (!source) return { index: undefined, key: undefined, value };
      const entry = node.entries[source.index] as Node;
      const body = source.isEqual ? this.#sliceEntry(entry) : this.#updateEntry(entry, value, spansLines);
      return { index: source.index, isMoved: source.isMoved, body };
    });
  }

  /** Keeps the order of the existing properties, and puts each new one behind the one it follows in `values`. */
  #toProperties(node: Node, values: Record<string, JsonValue>): Item[] {
    const spansLines = this.spansLines(node);
    const keys = node.entries.map(({ start }) => readKey(this.#text, start));
    // The last one of duplicate keys counts.
    const indices = new Map(keys.map((key, index) => [key, index]));
    const additions = new Map<number, Item[]>();
    let previousIndex = -1;
    for (const [key, value] of Object.entries(values)) {
      const index = indices.get(key);
      if (index !== undefined) {
        previousIndex = index;
        continue;
      }
      const siblings = additions.get(previousIndex);
      const item: Item = { index, key, value };
      if (siblings) siblings.push(item);
      else additions.set(previousIndex, [item]);
    }

    const groups = [additions.get(-1) ?? []];
    for (const [index, entry] of node.entries.entries()) {
      const key = keys[index] as string;
      if (Object.hasOwn(values, key)) {
        const isEffective = indices.get(key) === index;
        const body = isEffective
          ? this.#updateEntry(entry, values[key] as JsonValue, spansLines)
          : this.#sliceEntry(entry);
        groups.push([{ index, body }]);
      }
      groups.push(additions.get(index) ?? []);
    }
    return groups.flat();
  }

  #updateEntry(entry: Node, value: JsonValue, isMultiline: boolean): string {
    return this.#text.slice(entry.start, entry.offset) + this.update(entry, value, isMultiline);
  }

  // code-gauge-allow functionCognitiveComplexity -- both kinds of items advance the same position in the old entries.
  #render(node: Node, items: readonly Item[], isMultiline: boolean): string {
    const lastEntry = node.entries.at(-1);
    if (!lastEntry) return this.#fill(node, items, isMultiline);

    const { chunks, header, tail } = this.#readLayout(node);
    const valueIndent = this.spansLines(node) ? this.#getLineIndent(lastEntry.start) : undefined;
    const pieces: Piece[] = [];
    const keptIndices = new Set(items.map((item) => (item.isMoved ? undefined : item.index)));
    let nextIndex = 0;
    for (const item of items) {
      const isFirst = pieces.length === 0;
      if (item.index === undefined || item.isMoved) {
        const neighbor = (chunks[nextIndex] ?? chunks.at(-1)) as Chunk;
        const isReplacing = nextIndex < chunks.length && !keptIndices.has(nextIndex);
        const moved = item.index === undefined ? undefined : chunks[item.index];
        const piece = this.#createPiece(item, neighbor, isFirst || isReplacing, valueIndent, moved);
        pieces.push(isReplacing ? { ...piece, loose: neighbor.loose } : piece);
        if (isReplacing) nextIndex++;
      } else {
        const before = this.#closeGap(chunks, nextIndex, item.index, isFirst);
        pieces.push({ ...(chunks[item.index] as Chunk), before, body: item.body });
        nextIndex = item.index + 1;
      }
    }

    const kept = joinDetached(chunks.slice(nextIndex));
    const separator =
      startsWithLineBreak(tail) || kept.trim() === '' ? '' : this.#format.lineBreak + this.#getLineIndent(node.offset);
    const newTail = kept.trimEnd() + separator + tail;
    const [opening, closing] = getBrackets(node);
    if (pieces.length === 0 && (header + newTail).trim() === '') return opening + closing;
    return opening + this.#join(node, header, pieces, newTail, lastEntry.comma !== undefined) + closing;
  }

  /**
   * Places an entry as its neighbor is placed.
   *
   * @param takesPlace Whether the entry goes below the detached comments of its neighbor.
   * @param valueIndent The indentation of the line that a new array or object starts in, if it may span lines.
   * @param moved The place that the entry comes from, whose comments it brings along.
   */
  #createPiece(
    item: Item,
    neighbor: Chunk,
    takesPlace: boolean,
    valueIndent: string | undefined,
    moved = EMPTY_CHUNK
  ): Piece {
    const { place } = neighbor;
    const ownIndent = getIndent(place);
    const { after, beforeComma } = moved;
    let before = takesPlace || ownIndent !== undefined ? place : getSpace(this.#format);
    // Comments in the lines above the moved entry keep their lines.
    if (moved.before.trim() !== '') {
      before = startsWithLineBreak(moved.before) ? moved.before : before + moved.before.trimStart();
    }
    if (takesPlace) {
      before = neighbor.detached + before;
      neighbor.detached = '';
    }
    const body = this.#stringifyItem(item, valueIndent === undefined ? undefined : (ownIndent ?? valueIndent));
    return { before, body, beforeComma, loose: '', after };
  }

  /** Writes a container without entries. Its comments stay above the new entries. */
  #fill(node: Node, items: readonly Item[], isMultiline: boolean): string {
    if (items.length === 0) return this.#slice(node);

    const { header, tail } = this.#readLayout(node);
    const [opening, closing] = getBrackets(node);
    // In one line, the comments would belong to the first entry.
    if (!isMultiline && header === '' && !this.spansLines(node)) {
      const space = getSpace(this.#format);
      const padding = node.kind === 'object' ? space : '';
      const content = items.map((item) => this.#stringifyItem(item)).join(`,${space}`);
      return opening + padding + content + padding + closing;
    }

    const { indentUnit, lineBreak } = this.#format;
    const indent = this.#getLineIndent(node.offset);
    const separator = lineBreak + indent + indentUnit;
    const comments = tail.trim() === '' ? '' : tail.trimEnd() + lineBreak;
    const content = items.map((item) => this.#stringifyItem(item, indent + indentUnit)).join(`,${separator}`);
    return opening + header + comments + separator + content + lineBreak + indent + closing;
  }

  #stringifyItem(item: Item, indent?: string): string {
    if (item.index !== undefined) return item.body;
    return item.key === undefined
      ? stringify(item.value, this.#format, indent)
      : stringifyProperty(item.key, item.value, this.#format, indent);
  }

  /** Returns what precedes the existing entry `index` when those from `deletedStart` before it are deleted. */
  #closeGap(chunks: readonly Chunk[], deletedStart: number, index: number, isFirst: boolean): string {
    const { before, detached } = chunks[index] as Chunk;
    const deleted = chunks.slice(deletedStart, index);
    const joined = joinDetached(deleted);
    const kept = isFirst && joined.trim() === '' ? '' : joined;
    if (startsWithLineBreak(detached + before)) {
      if (kept.trim() !== '') return kept + detached + before;
      return (isFirst && index > 0 && detached.trim() === '' ? '' : detached || kept) + before;
    }

    // An entry within a line takes over the start of the line if that is deleted.
    const lineStart = deleted.map((chunk) => splitLoose(chunk).place).findLast(startsWithLineBreak);
    if (lineStart !== undefined) return kept + lineStart + before.trimStart();
    if (isFirst) return (chunks[0] as Chunk).place + before.trimStart();
    // The first entry has no space before it if it follows the opening bracket.
    return index === 0 ? getSpace(this.#format) + before.trimStart() : before;
  }

  // code-gauge-allow functionCognitiveComplexity -- the place of a comma depends on all that surrounds it.
  #join(node: Node, header: string, pieces: readonly Piece[], tail: string, hasTrailingComma: boolean): string {
    let output = header;
    let previousComments = header;
    for (const [i, { after, before, beforeComma, body, loose }] of pieces.entries()) {
      const next = pieces[i + 1];
      const comma = next !== undefined || hasTrailingComma ? ',' : '';
      output += this.#breakAfterLineComment(previousComments, before, node, this.#format.indentUnit);
      const end = next && isCommaLast(after, next.before) ? after + comma : comma + after;
      // A comment that takes the place of a comma in a later line would not belong to the entry any more.
      const isTrimmed = loose.trim() === '' ? !end.startsWith(',') : end === '' && startsWithLineBreak(tail);
      const rest = (isTrimmed ? loose.trimEnd() : loose) + end;
      output += body + beforeComma;
      if (rest !== '') output += this.#breakAfterLineComment(beforeComma, rest, node, this.#format.indentUnit);
      previousComments = rest === '' ? beforeComma : after;
    }
    return output + this.#breakAfterLineComment(previousComments, tail, node, '');
  }

  #breakAfterLineComment(comments: string, following: string, node: Node, indentUnit: string): string {
    if (!endsWithLineComment(comments) || startsWithLineBreak(following)) return following;
    return this.#format.lineBreak + this.#getLineIndent(node.offset) + indentUnit + following.trimStart();
  }

  #readLayout(node: Node): Layout {
    const layout: Layout = { header: '', chunks: [], tail: '' };
    let gapStart = node.offset + 1;
    let previous: Chunk | undefined;
    for (const { comma, end, start } of node.entries) {
      const { sameLine, ...gap } = splitGap(this.#text.slice(gapStart, start), false);
      if (previous) previous.after = sameLine;
      else layout.header = sameLine;
      const trailing = this.#text.slice(end, comma ?? end);
      const { sameLine: beforeComma } = splitGap(trailing, true);
      previous = { ...gap, beforeComma, loose: trailing.slice(beforeComma.length), after: '' };
      layout.chunks.push(previous);
      gapStart = comma === undefined ? end : comma + 1;
    }
    const { detached, before, sameLine } = splitGap(this.#text.slice(gapStart, node.end - 1), true);
    if (previous) previous.after = sameLine;
    else layout.header = sameLine;
    layout.tail = detached + before;
    return layout;
  }

  #sliceEntry(entry: Node): string {
    return this.#text.slice(entry.start, entry.end);
  }

  /** Returns the JSON of the node. Unlike `parse`, this does not collect the comments, which only slow down edits. */
  #toJson(node: Node): string {
    if (node.kind === 'scalar') return this.#slice(node);
    if (node.kind === 'array') return `[${node.entries.map((entry) => this.#toJson(entry)).join(',')}]`;
    const properties = node.entries.map((entry) => `${readKeyText(this.#text, entry.start)}:${this.#toJson(entry)}`);
    return `{${properties.join(',')}}`;
  }

  #slice(node: Node): string {
    return this.#text.slice(node.offset, node.end);
  }
}

/**
 * Splits whitespace and comments into those in the line of what precedes the gap, unless an entry follows in
 * that line, the part up to the last blank line, and the rest with its `place`.
 */
function splitGap(
  gap: string,
  isBeforeClosing: boolean
): { sameLine: string } & Pick<Chunk, 'detached' | 'before' | 'place'> {
  let sameLineEnd: number | undefined;
  let detachedEnd = 0;
  let position = 0;
  for (;;) {
    const whitespaceEnd = skipWhitespace(gap, position);
    const lineBreaks = [...gap.slice(position, whitespaceEnd).matchAll(/\r\n|\r|\n/g)];
    if (lineBreaks.length > 0 || (whitespaceEnd === gap.length && isBeforeClosing)) {
      sameLineEnd ??= position + (lineBreaks[0]?.index ?? 0);
    }
    if (lineBreaks.length > 1) detachedEnd = position + (lineBreaks.at(-1) as RegExpExecArray).index;
    if (whitespaceEnd === gap.length) break;
    position = findCommentEnd(gap, whitespaceEnd) as number;
  }
  sameLineEnd ??= 0;
  detachedEnd = Math.max(detachedEnd, sameLineEnd);
  return {
    sameLine: gap.slice(0, sameLineEnd),
    detached: gap.slice(sameLineEnd, detachedEnd),
    before: gap.slice(detachedEnd),
    place: getPlace(gap),
  };
}

function getBrackets(node: Node): readonly [opening: string, closing: string] {
  return node.kind === 'array' ? ['[', ']'] : ['{', '}'];
}

/** Returns the comments that remain before the comma of a deleted entry, and the place for the next entry. */
function splitLoose({ loose, place }: Chunk): Pick<Chunk, 'detached' | 'place'> {
  if (loose.trim() === '') return { detached: '', place };
  const { before, detached, place: loosePlace } = splitGap(loose, true);
  return { detached: detached + before.trimEnd(), place: loosePlace };
}

/** Joins what remains of deleted entries: their detached comments, or else one of their blank lines. */
function joinDetached(chunks: readonly Chunk[]): string {
  const texts = chunks.flatMap((chunk) => [chunk.detached, splitLoose(chunk).detached]);
  return texts.filter((text) => text.trim() !== '').join('') || (texts.find((text) => text !== '') ?? '');
}

/** Expects whitespace and comments without a line break outside comments. */
function endsWithLineComment(comments: string): boolean {
  let position = skipWhitespace(comments, 0);
  while (position < comments.length) {
    if (comments.startsWith('//', position)) return true;
    position = skipWhitespace(comments, findCommentEnd(comments, position) as number);
  }
  return false;
}

/** Whether the comma goes behind the comments, which would belong to the next entry behind a comma in the same line. */
function isCommaLast(comments: string, nextBefore: string): boolean {
  return comments.trim() !== '' && !startsWithLineBreak(nextBefore) && !endsWithLineComment(comments);
}

function startsWithLineBreak(text: string): boolean {
  return hasLineBreak(getLeadingWhitespace(text));
}

function getLeadingWhitespace(text: string): string {
  return text.slice(0, skipWhitespace(text, 0));
}

function hasLineBreak(text: string): boolean {
  return /[\r\n]/.test(text);
}
