import type { CommentedContainer, EntryComments } from './scan.js';
import { createEntryComments } from './scan.js';
import { pushAll, readKey } from './text.js';
import type { Node } from './tree.js';
import { parseTree } from './tree.js';

/** The comments of an array or object, or of a whole text, which is like an array of its value. */
export interface ContainerComments {
  header: string[];
  head: string[];
  /** The keys are keys of properties or indices of elements at the time of parsing. */
  entries: Map<unknown, EntryComments>;
  tail: string[];
  /** The identities of the elements that `entries` has comments for, by their indices. */
  identities: ReadonlyMap<unknown, unknown>;
  /** The identities of all elements at the time of parsing. Undefined if each one in `identities` was unique. */
  elements: readonly unknown[] | undefined;
}

// Kept outside the values, so that comments show up in no comparison, copy, or serialization of them.
const containerComments = new WeakMap<object, ContainerComments>();
const textComments = new WeakMap<object, ContainerComments>();
/** Stand for objects and arrays, so that comments do not keep deleted elements in memory. */
const identities = new WeakMap<object, symbol>();
const negativeZero = Symbol('-0');

export function getComments(value: object): ContainerComments | undefined {
  return containerComments.get(value);
}

/** Returns the comments around a value that was the root of a text. */
export function getTextComments(value: object): ContainerComments | undefined {
  return textComments.get(value);
}

/** Returns what is the same for the same element only. */
export function getIdentity(element: unknown): unknown {
  if (Object.is(element, -0)) return negativeZero;
  return isObject(element) ? (identities.get(element) ?? element) : element;
}

// code-gauge-allow functionCognitiveComplexity -- a container can lack its value for several reasons.
export function attachComments(text: string, root: unknown, commented: readonly CommentedContainer[]): void {
  const values = new Map<CommentedContainer, unknown>();
  let overridden: ReadonlySet<number> | undefined;
  for (const container of commented) {
    const { keyCount, parent, place } = container;
    if (!parent) {
      values.set(container, [root]);
      if (isObject(root)) textComments.set(root, convert(text, container, [root]));
      continue;
    }
    const parentValue = values.get(parent) as Record<string | number, unknown> | undefined;
    const value = parentValue?.[parent.isObject ? readKey(text, place) : place];
    if (!isObject(value) || (parent.isObject && overridden?.has(place))) continue;
    if (container.isObject && Object.keys(value).length !== keyCount) overridden ??= findOverridden(text);
    values.set(container, value);
    const { entries, head, header, tail } = container;
    if (header.length + head.length + entries.size + tail.length > 0)
      containerComments.set(value, convert(text, container, value));
  }
}

/** Returns the offsets of the keys that follow again in the same object. */
function findOverridden(text: string): Set<number> {
  const overridden = new Set<number>();
  const nodes = [parseTree(text) as Node];
  for (let node = nodes.pop(); node; node = nodes.pop()) {
    pushAll(nodes, node.entries);
    if (node.kind !== 'object') continue;
    const starts = new Map<string, number>();
    for (const { start } of node.entries) {
      const key = readKey(text, start);
      const previousStart = starts.get(key);
      if (previousStart !== undefined) overridden.add(previousStart);
      starts.set(key, start);
    }
  }
  return overridden;
}

function convert(
  text: string,
  { entries, head, header, isObject: isObjectNode, tail }: CommentedContainer,
  value: object
): ContainerComments {
  const convertedEntries = new Map<unknown, EntryComments>();
  for (const [place, comments] of entries) {
    const key = isObjectNode ? readKey(text, place) : place;
    const converted = convertedEntries.get(key) ?? createEntryComments();
    convertedEntries.set(key, converted);
    pushAll(converted.before, copy(comments.before));
    pushAll(converted.inline, copy(comments.inline));
    pushAll(converted.after, copy(comments.after));
  }
  const elements = Array.isArray(value) ? (value as unknown[]) : [];
  const commentedIndices = Array.isArray(value) ? [...entries.keys()] : [];
  return {
    header: copy(header),
    head: copy(head),
    entries: convertedEntries,
    tail: copy(tail),
    identities: new Map(commentedIndices.map((i) => [i, createIdentity(elements[i])])),
    // An identity for each element would take much memory.
    elements: hasRepeated(elements, commentedIndices) ? elements.map(createIdentity) : undefined,
  };
}

/** Whether an element at one of the indices equals another element. Parsed objects and arrays never do. */
function hasRepeated(elements: readonly unknown[], indices: readonly number[]): boolean {
  const candidates = new Set(indices.map((i) => elements[i]).filter((element) => !isObject(element)));
  return candidates.size > 0 && elements.filter((element) => candidates.has(element)).length > candidates.size;
}

function createIdentity(element: unknown): unknown {
  if (isObject(element) && !identities.has(element)) identities.set(element, Symbol('element'));
  return getIdentity(element);
}

/** A part of a string may keep the whole string in memory, so this creates new ones. */
function copy(texts: string[]): string[] {
  // oxlint-disable-next-line unicorn/prefer-structured-clone -- It is not a part of ECMAScript.
  return texts.length === 0 ? texts : (JSON.parse(JSON.stringify(texts)) as string[]);
}

export function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}
