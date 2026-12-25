import type { JsonValue } from './format.js';

/** An old element that a new one continues. */
export interface Source {
  index: number;
  /** Whether the element is equal but no longer in the order of the others. */
  isMoved: boolean;
}

/** Limits the time where an exact comparison would take quadratic time. Beyond it, the result may be suboptimal. */
const MAX_COMPARISONS = 1_000_000;
/** The number of equal old elements compared with each new one beyond that limit. */
const MAX_CANDIDATES = 16;

/**
 * Finds the old element that each new one continues, in this order:
 *
 * 1. equal elements in the same order (a longest common subsequence),
 * 2. equal elements elsewhere,
 * 3. between those of step 1, the arrays and objects that share the most content, in the same order, and
 * 4. between those of steps 1 and 3, all the others if as many are new as old.
 */
export function alignElements(oldValues: readonly unknown[], newValues: readonly JsonValue[]): (Source | undefined)[] {
  const oldKeys = oldValues.map(toComparable);
  const newKeys = newValues.map(toComparable);
  const sources = matchInOrder(oldKeys, newKeys);
  const movedSources = matchElsewhere(oldKeys, newKeys, sources);

  for (const { newIndices, oldIndices } of findGaps(sources, movedSources, oldKeys.length)) {
    for (const [oldIndex, newIndex] of matchSimilar(oldValues, newValues, oldIndices, newIndices)) {
      sources[newIndex] = oldIndex;
    }
  }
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
  const candidateRadius = pairCount > MAX_COMPARISONS ? MAX_CANDIDATES / 2 : Infinity;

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
    if (!isIncluded(i)) continue;
    const indices = groups.get(key);
    if (indices) indices.push(i);
    else groups.set(key, [i]);
  }
  return groups;
}

/** Pairs arrays with arrays and objects with objects in ascending order, so that the pairs share the most content. */
function matchSimilar(
  oldValues: readonly unknown[],
  newValues: readonly unknown[],
  oldIndices: readonly number[],
  newIndices: readonly number[]
): [oldIndex: number, newIndex: number][] {
  const newContents = newIndices.map((index) => collectContent(newValues[index]));
  const contentSize = newContents.reduce((sum, { size }) => sum + size, 0);
  if (contentSize === 0 || oldIndices.length * (contentSize + newIndices.length) > MAX_COMPARISONS) return [];

  const oldContents = oldIndices.map((index) => collectContent(oldValues[index]));
  // `scores[i][j]` is the most that the old elements from i and the new ones from j can share.
  const scores = Array.from({ length: oldIndices.length + 1 }, () =>
    Array.from({ length: newIndices.length + 1 }, () => 0)
  );
  const getScore = (i: number, j: number): number => (scores[i] as number[])[j] as number;
  for (let i = oldIndices.length - 1; i >= 0; i--) {
    for (let j = newIndices.length - 1; j >= 0; j--) {
      const sharedCount = countShared(newContents[j] as Set<string>, oldContents[i] as Set<string>);
      const pairedScore = sharedCount === 0 ? 0 : sharedCount + getScore(i + 1, j + 1);
      (scores[i] as number[])[j] = Math.max(pairedScore, getScore(i + 1, j), getScore(i, j + 1));
    }
  }

  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < oldIndices.length && j < newIndices.length) {
    if (getScore(i, j) === getScore(i + 1, j)) i++;
    else if (getScore(i, j) === getScore(i, j + 1)) j++;
    else pairs.push([oldIndices[i++] as number, newIndices[j++] as number]);
  }
  return pairs;
}

function countShared(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let count = 0;
  for (const item of left) if (right.has(item)) count++;
  return count;
}

/** Returns the scalars in an array or object with their keys. Array elements have no index, since they may shift. */
function collectContent(value: unknown): Set<string> {
  const content = new Set<string>();
  if (typeof value === 'object' && value !== null) collect(value, '');
  return content;

  function collect(nested: unknown, path: string): void {
    if (typeof nested !== 'object' || nested === null) {
      content.add(path + JSON.stringify(nested));
    } else if (Array.isArray(nested)) {
      for (const element of nested) collect(element, `${path}[]`);
    } else {
      for (const [key, property] of Object.entries(nested)) collect(property, `${path}${JSON.stringify(key)}:`);
    }
  }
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
