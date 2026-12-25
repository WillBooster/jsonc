import { expect, test } from 'vitest';

import { parse, parseDocument } from '../../src/index.js';

const SCALE = 10;
const TIMEOUT = 60_000;

test.each<[string, (size: number) => string]>([
  ['many properties', (size) => `{${'"a" : [1, true, "b"], // c\n'.repeat(size)}}`],
  ['many distinct keys', (size) => `{${Array.from({ length: size }, (_, i) => `"${i}":${i}`).join(',')}}`],
  ['a long string with escapes', (size) => String.raw`"${String.raw`\n\u0061b`.repeat(size)}"`],
  ['a long number', (size) => '1'.repeat(size * 10)],
  ['much whitespace', (size) => `[${' \n'.repeat(size * 5)}]`],
  ['many comments', (size) => '/**/ //\n'.repeat(size * 3)],
  ['an unterminated comment after many openings', (size) => `1 ${'/*'.repeat(size * 5)}`],
  ['an unterminated string after many lines', (size) => `[${'"a",\n'.repeat(size)}"`],
  ['many openings', (size) => '['.repeat(size * 5)],
])(
  'parses %s in linear time',
  (_, createInput) => {
    expectLinearTime(10_000, createInput, (text) => {
      try {
        parse(text, { uniqueKeys: true });
      } catch {
        // Finding the position of an error must take linear time too.
      }
    });
  },
  TIMEOUT
);

test.each<[string, (size: number) => string]>([
  ['lines', (size) => `[${'\n  1, // a\n\n  // b\n\n  2,'.repeat(size)}]`],
  ['one line', (size) => `[${'1,{"a":2},'.repeat(size)}3]`],
  ['equal elements', (size) => `[${'1,'.repeat(size)}]`],
])(
  'edits an array written as %s in linear time',
  (_, createText) => {
    expectLinearTime(3000, createText, (text) => {
      const document = parseDocument(text);
      const values = document.toJS() as unknown[];
      document.setIn([], [0, ...values.filter((__, i) => i % 3 > 0), 4]);
      document.getComments();
    });
  },
  TIMEOUT
);

function expectLinearTime(size: number, createInput: (size: number) => string, run: (input: string) => void): void {
  const [small, large] = [createInput(size), createInput(size * SCALE)];
  run(small);
  const smallTime = measure(() => run(small));
  const largeTime = measure(() => run(large));
  // Quadratic time would multiply the time by SCALE ** 2. The added milliseconds absorb timer and GC noise.
  expect(largeTime).toBeLessThan((smallTime + 2) * SCALE * 4);
}

/** The fastest of several runs, which other processes disturb the least. */
function measure(run: () => void): number {
  return Math.min(
    ...Array.from({ length: 5 }, () => {
      const start = performance.now();
      run();
      return performance.now() - start;
    })
  );
}
