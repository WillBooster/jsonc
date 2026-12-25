import type { JsonValue } from './format.js';

/** An old element that a new one continues. */
export interface Source {
  index: number;
  /** Whether the element is no longer in the order of the others. */
  isMoved: boolean;
}

/** With more pairs of equal elements than this, the match may be suboptimal, which keeps the time from growing quadratically. */
const MAX_PAIRS = 1_000_000;
/** The number of equal old elements compared with each new one beyond that limit. */
const MAX_CANDIDATES = 16;

/**
 * Finds the old element that each new one continues. Equal elements continue each other, and so do an old and a new array
 * or object that share scalars found in no other element. If their order changed, as few as possible are moved. Where as
 * many new as old elements are left between two of those in place, they continue each other in order.
 */
export function alignElements(oldValues: readonly unknown[], newValues: readonly JsonValue[]): (Source | undefined)[] {
  const oldKeys = oldValues.map(toComparable);
  const newKeys = newValues.map(toComparable);
  for (const [newIndex, oldIndex] of matchChanged(oldValues, newValues, oldKeys, newKeys)) {
    newKeys[newIndex] = oldKeys[oldIndex] as string;
  }
  const sources = matchInOrder(oldKeys, newKeys);
  const movedSources = matchElsewhere(oldKeys, newKeys, sources);
  for (const { newIndices, oldIndices } of findGaps(sources, movedSources, oldKeys.length)) {
    if (oldIndices.length !== newIndices.length) continue;
    for (const [i, newIndex] of newIndices.entries()) sources[newIndex] = oldIndices[i];
  }

  return newKeys.map((_, newIndex) => {
    const movedIndex = movedSources.get(newIndex);
    if (movedIndex !== undefined) return { index: movedIndex, isMoved: true };
    const index = sources[newIndex];
    return index === undefined ? undefined : { index, isMoved: false };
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

function groupIndices(keys: readonly string[], isIncluded: (index: number) => boolean): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  for (const [i, key] of keys.entries()) {
    if (isIncluded(i)) addTo(groups, key, i);
  }
  return groups;
}

/**
 * Maps new to old indices of changed elements. Scalars that several elements have in common do not tell which of them an
 * element continues, so only those count that a single old and a single new element have. Each of the two must share more
 * of them with the other than with any third element.
 */
function matchChanged(
  oldValues: readonly unknown[],
  newValues: readonly unknown[],
  oldKeys: readonly string[],
  newKeys: readonly string[]
): Map<number, number> {
  const oldOwners = findOwners(oldValues);
  const newOwners = findOwners(newValues);
  const oldLinks = new Map<number, number[]>();
  const newLinks = new Map<number, number[]>();
  for (const [scalar, newIndex] of newOwners) {
    const oldIndex = oldOwners.get(scalar);
    if (newIndex === undefined || oldIndex === undefined) continue;
    addTo(oldLinks, oldIndex, newIndex);
    addTo(newLinks, newIndex, oldIndex);
  }

  const oldKeySet = new Set(oldKeys);
  const newKeySet = new Set(newKeys);
  const result = new Map<number, number>();
  for (const [newIndex, oldIndices] of newLinks) {
    const oldIndex = findMostFrequent(oldIndices);
    if (oldIndex === undefined || findMostFrequent(oldLinks.get(oldIndex) ?? []) !== newIndex) continue;
    // An element that exists on both sides is unchanged.
    if (newKeySet.has(oldKeys[oldIndex] as string) || oldKeySet.has(newKeys[newIndex] as string)) continue;
    result.set(newIndex, oldIndex);
  }
  return result;
}

/** Maps each scalar in the arrays and objects among the values to the index of the only one that contains it, if so. */
function findOwners(values: readonly unknown[]): Map<string, number | undefined> {
  const owners = new Map<string, number | undefined>();
  for (const [index, value] of values.entries()) {
    if (typeof value !== 'object' || value === null) continue;
    for (const scalar of collectScalars(value)) owners.set(scalar, owners.has(scalar) ? undefined : index);
  }
  return owners;
}

/** Returns the scalars with their paths, in which array elements have no index, since they may shift. */
// code-gauge-allow functionCognitiveComplexity -- a recursive walk with one branch for each kind of value.
function collectScalars(value: object): Set<string> {
  const scalars = new Set<string>();
  collect(value, Array.isArray(value) ? 'array' : 'object');
  return scalars;

  function collect(nested: unknown, path: string): void {
    if (typeof nested !== 'object' || nested === null) {
      // No value to write equals a number too large for JavaScript.
      if (typeof nested !== 'number' || Number.isFinite(nested)) scalars.add(path + JSON.stringify(nested));
    } else if (Array.isArray(nested)) {
      for (const element of nested) collect(element, `${path}[]`);
    } else {
      for (const [key, property] of Object.entries(nested)) collect(property, `${path}${JSON.stringify(key)}:`);
    }
  }
}

/** Returns undefined if several values are the most frequent ones. */
function findMostFrequent(values: readonly number[]): number | undefined {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const [first, second] = [...counts].toSorted(([, left], [, right]) => right - left);
  return first?.[1] === second?.[1] ? undefined : first?.[0];
}

function addTo<Key>(groups: Map<Key, number[]>, key: Key, item: number): void {
  const group = groups.get(key);
  if (group) group.push(item);
  else groups.set(key, [item]);
}

/**
 * Equal for values that differ only in the order of keys. Numbers too large for JavaScript equal no value to write, so
 * they become an object whose keys are not in order.
 */
function toComparable(value: unknown): string {
  return JSON.stringify(value, (_, nested: unknown) => {
    if (typeof nested === 'number' && !Number.isFinite(nested)) return { b: 0, a: 0 };
    return typeof nested === 'object' && nested !== null && !Array.isArray(nested)
      ? Object.fromEntries(Object.entries(nested).toSorted(([left], [right]) => (left < right ? -1 : 1)))
      : nested;
  });
}
