import type { JsonValue } from './format.js';

/** An old element that a new one continues. */
export interface Source {
  index: number;
  /** Whether the element is no longer in the order of the others. */
  isMoved: boolean;
  /** Whether both are equal, apart from the order of keys. */
  isEqual: boolean;
}

/** With more pairs of equal elements than this, the match may be suboptimal, which keeps the time from growing quadratically. */
const MAX_PAIRS = 1_000_000;
/** The number of equal old elements compared with each new one beyond that limit. */
const MAX_CANDIDATES = 16;

/**
 * Finds the old element that each new one continues: an equal one, or the only one left between the same two elements in
 * place. If the order of equal elements changed, as few as possible are moved. Pairing other changed elements by what they
 * have in common would be a guess that may give an element the comments of another one.
 */
export function alignElements(oldValues: readonly unknown[], newValues: readonly JsonValue[]): (Source | undefined)[] {
  const oldKeys = oldValues.map(toComparable);
  const newKeys = newValues.map(toComparable);
  const sources = matchInOrder(oldKeys, newKeys);
  const movedSources = matchElsewhere(oldKeys, newKeys, sources);
  for (const { newIndices, oldIndices } of findGaps(sources, movedSources, oldKeys.length)) {
    const [newIndex] = newIndices;
    if (newIndex !== undefined && newIndices.length === 1 && oldIndices.length === 1) sources[newIndex] = oldIndices[0];
  }

  return newKeys.map((key, newIndex) => {
    const movedIndex = movedSources.get(newIndex);
    if (movedIndex !== undefined) return { index: movedIndex, isMoved: true, isEqual: true };
    const index = sources[newIndex];
    return index === undefined ? undefined : { index, isMoved: false, isEqual: oldKeys[index] === key };
  });
}

/** Yields the old and new elements without a match that lie between two matches in `sources`. */
function* findGaps(
  sources: readonly (number | undefined)[],
  movedSources: ReadonlyMap<number, number>,
  oldLength: number
): Generator<{ oldIndices: number[]; newIndices: number[] }> {
  const movedIndices = new Set(movedSources.values());
  let newIndices: number[] = [];
  let oldStart = 0;
  for (let newIndex = 0; newIndex <= sources.length; newIndex++) {
    const oldEnd = newIndex < sources.length ? sources[newIndex] : oldLength;
    if (oldEnd === undefined) {
      if (!movedSources.has(newIndex)) newIndices.push(newIndex);
      continue;
    }
    const oldIndices = Array.from({ length: oldEnd - oldStart }, (_, i) => oldStart + i);
    yield { oldIndices: oldIndices.filter((i) => !movedIndices.has(i)), newIndices };
    newIndices = [];
    oldStart = oldEnd + 1;
  }
}

// code-gauge-allow functionNcss -- the steps of one algorithm share their state.
function matchInOrder(oldKeys: readonly string[], newKeys: readonly string[]): (number | undefined)[] {
  const sources = Array.from<number | undefined>({ length: newKeys.length });
  const shorterLength = Math.min(oldKeys.length, newKeys.length);
  let prefix = 0;
  while (prefix < shorterLength && oldKeys[prefix] === newKeys[prefix]) {
    sources[prefix] = prefix;
    prefix++;
  }
  let suffix = 0;
  while (suffix < shorterLength - prefix && oldKeys.at(-1 - suffix) === newKeys.at(-1 - suffix)) {
    suffix++;
    sources[newKeys.length - suffix] = oldKeys.length - suffix;
  }

  const oldIndices = groupIndices(oldKeys, (i) => i >= prefix && i < oldKeys.length - suffix);
  let pairCount = 0;
  for (let i = prefix; i < newKeys.length - suffix; i++) pairCount += oldIndices.get(newKeys[i] as string)?.length ?? 0;
  const candidateRadius = pairCount > MAX_PAIRS ? MAX_CANDIDATES / 2 : Infinity;

  // The Hunt-Szymanski algorithm: `chains[n]` ends the chain of n + 1 matches whose last old index is the smallest.
  interface Match {
    oldIndex: number;
    newIndex: number;
    previous: Match | undefined;
  }
  const chains: Match[] = [];
  const occurrences = new Map<string, number>();
  for (let newIndex = prefix; newIndex < newKeys.length - suffix; newIndex++) {
    const key = newKeys[newIndex] as string;
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    const candidates = (oldIndices.get(key) ?? []).slice(
      Math.max(0, occurrence - candidateRadius),
      occurrence + candidateRadius
    );
    // In descending order, so that one new element never extends a chain that it ends itself.
    for (const oldIndex of candidates.toReversed()) {
      const length = countSmaller(chains, oldIndex);
      chains[length] = { oldIndex, newIndex, previous: chains[length - 1] };
    }
  }
  for (let match = chains.at(-1); match; match = match.previous) sources[match.newIndex] = match.oldIndex;
  return sources;
}

function countSmaller(chains: readonly { oldIndex: number }[], oldIndex: number): number {
  let low = 0;
  let high = chains.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((chains[middle] as { oldIndex: number }).oldIndex < oldIndex) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Maps new indices to the old indices of equal elements, both of which `sources` leaves unmatched. */
function matchElsewhere(
  oldKeys: readonly string[],
  newKeys: readonly string[],
  sources: readonly (number | undefined)[]
): Map<number, number> {
  const matchedIndices = new Set(sources);
  const oldIndices = groupIndices(oldKeys, (i) => !matchedIndices.has(i));
  for (const indices of oldIndices.values()) indices.reverse();
  const result = new Map<number, number>();
  for (const [newIndex, key] of newKeys.entries()) {
    const oldIndex = sources[newIndex] === undefined ? oldIndices.get(key)?.pop() : undefined;
    if (oldIndex !== undefined) result.set(newIndex, oldIndex);
  }
  return result;
}

export function groupIndices<Key>(
  keys: readonly Key[],
  isIncluded: (index: number) => boolean = () => true
): Map<Key, number[]> {
  const groups = new Map<Key, number[]>();
  for (const [i, key] of keys.entries()) {
    if (isIncluded(i)) addTo(groups, key, i);
  }
  return groups;
}

function addTo<Key, Item>(groups: Map<Key, Item[]>, key: Key, item: Item): void {
  const group = groups.get(key);
  if (group) group.push(item);
  else groups.set(key, [item]);
}

/**
 * Equal for values that differ only in the order of keys. Numbers too large for JavaScript equal no value to write, so
 * they become an object whose keys are not in order.
 */
function toComparable(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value !== 'object' || value === null) return String(value);
  return JSON.stringify(value, (_, nested: unknown) => {
    if (typeof nested === 'number' && !Number.isFinite(nested)) return { b: 0, a: 0 };
    return typeof nested === 'object' && nested !== null && !Array.isArray(nested)
      ? Object.fromEntries(Object.entries(nested).toSorted(([left], [right]) => (left < right ? -1 : 1)))
      : nested;
  });
}
