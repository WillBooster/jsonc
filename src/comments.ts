import type { CommentedContainer, EntryComments } from './scan.js';
import { moveInlineAbove } from './scan.js';
import { pushAll, readKey } from './text.js';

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

const noIdentities: ReadonlyMap<number, unknown> = new Map();

export function attachComments(text: string, root: unknown, commented: readonly CommentedContainer[]): void {
  if (!isObject(root)) return;
  const values = new Map<CommentedContainer, object>();
  const overridden = new Set<number>();
  for (const container of commented) {
    const { parent, place, childKeys } = container;
    const value = parent ? getChild(text, values.get(parent), parent.isObject, place, overridden) : [root];
    if (!value) continue;
    values.set(container, value);
    if (childKeys && childKeys.length > 1 && Object.keys(value).length !== container.keyCount)
      markOverridden(text, childKeys, overridden);
    const { entries, head, header, tail } = container;
    if (header.length + head.length + entries.size + tail.length === 0) continue;
    if (parent) containerComments.set(value, convert(text, container, value));
    else textComments.set(root, convert(text, container, value));
  }
}

function getChild(
  text: string,
  parent: object | undefined,
  isProperty: boolean,
  place: number,
  overridden: ReadonlySet<number>
): object | undefined {
  if (!parent || (isProperty && overridden.has(place))) return undefined;
  const value = (parent as Record<string | number, unknown>)[isProperty ? readKey(text, place) : place];
  return isObject(value) ? value : undefined;
}

// A final primitive already fails the object check in getChild.
function markOverridden(text: string, offsets: readonly number[], overridden: Set<number>): void {
  const seen = new Set<string>();
  for (let i = offsets.length - 1; i >= 0; i--) {
    const offset = offsets[i] as number;
    const key = readKey(text, offset);
    if (seen.has(key)) overridden.add(offset);
    else seen.add(key);
  }
}

function convert(
  text: string,
  { entries, head, header, isObject: isObjectNode, tail, parent }: CommentedContainer,
  value: object
): ContainerComments {
  const properties = isObjectNode ? new Map<string, EntryComments>() : undefined;
  for (const [place, comments] of entries) {
    comments.before = copy(comments.before);
    comments.inline = copy(comments.inline);
    comments.after = copy(comments.after);
    if (!properties) continue;
    const key = readKey(text, place);
    const previous = properties.get(key);
    if (previous) {
      if (comments.before.length > 0) moveInlineAbove(previous);
      pushAll(previous.before, comments.before);
      pushAll(previous.inline, comments.inline);
      pushAll(previous.after, comments.after);
    } else properties.set(key, comments);
  }
  const result: ContainerComments = {
    header: copy(header),
    head: copy(head),
    entries: properties ?? entries,
    tail: copy(tail),
    identities: noIdentities,
    elements: undefined,
  };
  if (parent && Array.isArray(value) && entries.size > 0) trackElements(result, value, entries);
  return result;
}

function trackElements(
  result: ContainerComments,
  elements: readonly unknown[],
  entries: ReadonlyMap<number, EntryComments>
): void {
  const byIndex = new Map<number, unknown>();
  const candidates = new Set<unknown>();
  for (const i of entries.keys()) {
    const element = elements[i];
    const identity = createIdentity(element);
    byIndex.set(i, identity);
    if (!isObject(element)) candidates.add(identity);
  }
  result.identities = byIndex;
  if (candidates.size === 0) return;
  let remaining = candidates.size;
  for (const element of elements) {
    if (candidates.has(getIdentity(element)) && --remaining < 0) {
      result.elements = elements.map(createIdentity);
      return;
    }
  }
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
