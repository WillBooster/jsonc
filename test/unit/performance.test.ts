import { expect, test } from 'vitest';

import { parse, parseDocument } from '../../src/index.js';

const SCALE = 10;
const TIMEOUT = 60_000;

test.each<[string, (size: number) => string, isMalformed?: boolean]>([
  ['many properties', (size) => `{${Array.from({ length: size }, (_, i) => `"${i}" : [1, "b"], // c\n`).join('')}}`],
  ['a long string with escapes', (size) => `"${String.raw`\n\u0061b`.repeat(size)}"`],
  ['a long number', (size) => '1'.repeat(size * 10)],
  ['much whitespace', (size) => `[${' \n'.repeat(size * 5)}]`],
  ['many comments', (size) => `${'/**/ //\n'.repeat(size * 3)}1`],
  ['an unterminated comment after many openings', (size) => `1 ${'/* '.repeat(size * 5)}`, true],
  ['an unterminated string after many lines', (size) => `[${'"a",\n'.repeat(size)}"`, true],
])(
  'parses %s in linear time',
  (_, createInput, isMalformed = false) => {
    expectLinearTime(10_000, createInput, (text) => {
      // Finding the position of an error must take linear time too.
      if (isMalformed) expect(() => parse(text)).toThrow('Unterminated');
      else parse(text, { uniqueKeys: true });
    });
  },
  TIMEOUT
);

test.each<[string, (size: number) => string]>([
  ['lines', (size) => `[${'\n  1, // a\n\n  // b\n\n  2,'.repeat(size)}]`],
  ['one line', (size) => `[${'1,{"a":2},'.repeat(size)}3]`],
  ['one of several lines', (size) => `[\n${'1,{"a":2},'.repeat(size)}3]`],
  ['equal elements', (size) => `[${'1,'.repeat(size)}]`],
])(
  'edits an array written as %s in linear time',
  (_, createText) => {
    expectLinearTime(3000, createText, (text) => {
      const document = parseDocument(text);
      const values = document.toJS() as unknown[];
      document.setIn([], [0, ...values.filter((__, i) => i % 3 > 0), 4]);
      document.getComments();

      const replaced = parseDocument(text);
      const changes = values.map((__, i) => (i % 2 === 0 ? -i : [i]));
      replaced.setIn([], changes);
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

/** The least CPU time of several runs in milliseconds, which other processes disturb less than the elapsed time. */
function measure(run: () => void): number {
  return Math.min(
    ...Array.from({ length: 5 }, () => {
      const start = process.cpuUsage();
      run();
      const { system, user } = process.cpuUsage(start);
      return (system + user) / 1000;
    })
  );
}
