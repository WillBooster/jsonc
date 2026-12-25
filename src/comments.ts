import type { CommentedContainer, EntryComments } from './scan.js';
import { addAfter, createEntryComments } from './scan.js';
import { findStringEnd, pushAll } from './text.js';

/** The comments of an array or object, or of a whole text, which is like an array of its value. */
export interface ContainerComments {
  header: string[];
  /** The keys are keys of properties or indices of elements at the time of parsing. */
  entries: Map<unknown, EntryComments>;
  tail: string[];
  /** The elements of the array at the time of parsing, or the keys of the object that `entries` needs an order of. */
  parsed: readonly unknown[];
}

// Kept outside the values, so that comments show up in no comparison, copy, or serialization of them.
const containerComments = new WeakMap<object, ContainerComments>();
const textComments = new WeakMap<object, ContainerComments>();

export function getComments(value: object): ContainerComments | undefined {
  return containerComments.get(value);
}

/** Returns the comments around a value that was the root of a text. */
export function getTextComments(value: object): ContainerComments | undefined {
  return textComments.get(value);
}

export function attachComments(text: string, root: unknown, commented: readonly CommentedContainer[]): void {
  const values = new Map<CommentedContainer, unknown>();
  for (const container of commented) {
    const { isObject, keyCount, parent, place } = container;
    if (!parent) {
      values.set(container, [root]);
      if (isContainer(root)) textComments.set(root, convert(text, container, [root]));
      continue;
    }
    const parentValue = values.get(parent) as Record<string | number, unknown> | undefined;
    const value = parentValue?.[parent.isObject ? readKey(text, place) : place];
    if (!isContainer(value)) continue;
    // With duplicate keys, the text at a place may be that of an overridden value, whose comments must not move to others.
    if (!isObject || Object.keys(value).length === keyCount) values.set(container, value);
    const { entries, header, tail } = container;
    if (header.length + entries.size + tail.length > 0) containerComments.set(value, convert(text, container, value));
  }
}

function convert(
  text: string,
  { entries, header, isObject, tail }: CommentedContainer,
  value: object
): ContainerComments {
  const convertedEntries = new Map<unknown, EntryComments>();
  for (const [place, comments] of entries) {
    const key = isObject ? readKey(text, place) : place;
    const converted = convertedEntries.get(key) ?? createEntryComments();
    convertedEntries.set(key, converted);
    pushAll(converted.detached, copy(comments.detached));
    pushAll(converted.before, copy(comments.before));
    pushAll(converted.inline, copy(comments.inline));
    for (const comment of copy(comments.after)) addAfter(converted, comment);
  }
  return {
    header: copy(header),
    entries: convertedEntries,
    tail: copy(tail),
    parsed: Array.isArray(value) ? [...(value as unknown[])] : getKeys(value, convertedEntries),
  };
}

/** The order of all keys matters only for detached comments, which stay when their entry is deleted. */
function getKeys(value: object, entries: ReadonlyMap<unknown, EntryComments>): unknown[] {
  const hasDetached = [...entries.values()].some(({ detached }) => detached.length > 0);
  return hasDetached ? Object.keys(value) : [...entries.keys()];
}

function readKey(text: string, offset: number): string {
  return JSON.parse(text.slice(offset, findStringEnd(text, offset))) as string;
}

/** A part of a string may keep the whole string in memory, so this creates new ones. */
function copy(texts: string[]): string[] {
  // oxlint-disable-next-line unicorn/prefer-structured-clone -- It is not a part of ECMAScript.
  return texts.length === 0 ? texts : (JSON.parse(JSON.stringify(texts)) as string[]);
}

function isContainer(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}
