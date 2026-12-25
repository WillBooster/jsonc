import type { JsonValue } from './format.js';

/** Equal elements repeated more often than this may be matched suboptimally, which keeps the time from growing quadratically. */
const MAX_CANDIDATES = 16;

/**
 * Finds for each new element the old element it continues, in ascending order: equal elements first (a longest common
 * subsequence), then, where as many elements were replaced as added between two of those, the replaced ones in order.
 */
export function alignElements(oldValues: readonly unknown[], newValues: readonly JsonValue[]): (number | undefined)[] {
  const oldKeys = oldValues.map(toComparable);
  const newKeys = newValues.map(toComparable);
  const sources = matchEqualElements(oldKeys, newKeys);

  let oldStart = 0;
  let newStart = 0;
  for (let newEnd = 0; newEnd <= newKeys.length; newEnd++) {
    const oldEnd = newEnd < newKeys.length ? sources[newEnd] : oldKeys.length;
    if (oldEnd === undefined) continue;
    if (oldEnd - oldStart === newEnd - newStart) {
      for (let i = newStart; i < newEnd; i++) sources[i] = oldStart + i - newStart;
    }
    oldStart = oldEnd + 1;
    newStart = newEnd + 1;
  }
  return sources;
}

// code-gauge-allow functionNcss -- the steps of one algorithm share their state.
function matchEqualElements(oldKeys: readonly string[], newKeys: readonly string[]): (number | undefined)[] {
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

  const oldIndices = new Map<string, number[]>();
  for (let i = prefix; i < oldKeys.length - suffix; i++) {
    const key = oldKeys[i] as string;
    const indices = oldIndices.get(key);
    if (indices) indices.push(i);
    else oldIndices.set(key, [i]);
  }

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
      Math.max(0, occurrence - MAX_CANDIDATES / 2),
      occurrence + MAX_CANDIDATES / 2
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

/** Equal for values that differ only in the order of keys. */
function toComparable(value: unknown): string {
  return JSON.stringify(value, (_, nested: unknown) =>
    typeof nested === 'object' && nested !== null && !Array.isArray(nested)
      ? Object.fromEntries(Object.entries(nested).toSorted(([left], [right]) => (left < right ? -1 : 1)))
      : nested
  );
}
