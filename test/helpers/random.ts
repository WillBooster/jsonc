export interface Random {
  integer: (exclusiveMax: number) => number;
  pick: <T>(values: readonly T[]) => T;
  text: (alphabet: readonly string[], maxLength: number) => string;
}

/** A deterministic generator (mulberry32), so that a failing case can be reproduced from its seed. */
export function createRandom(seed: number): Random {
  let state = seed;
  const integer = (exclusiveMax: number): number => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % exclusiveMax;
  };
  const pick = <T>(values: readonly T[]): T => values[integer(values.length)] as T;
  const text = (alphabet: readonly string[], maxLength: number): string =>
    Array.from({ length: integer(maxLength + 1) }, () => pick(alphabet)).join('');
  return { integer, pick, text };
}
