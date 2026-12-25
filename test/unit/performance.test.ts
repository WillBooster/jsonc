import v8 from 'node:v8';
import vm from 'node:vm';

import { expect, test } from 'vitest';

import { parse, parseDocument, stringify } from '../../src/index.js';

const SCALE = 10;
const TIMEOUT = 60_000;

test.each<[string, (size: number) => string, isMalformed?: boolean]>([
  ['many properties', (size) => `{${Array.from({ length: size }, (_, i) => `"${i}" : [1, "b"], // c\n`).join('')}}`],
  ['a long string with escapes', (size) => `"${String.raw`\n\u0061b`.repeat(size)}"`],
  ['a long number', (size) => `0.${'1'.repeat(size * 10)}`],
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
      else stringify(parse(text, { uniqueKeys: true }));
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

test(
  'many separate edits do not parse the rest of the document again',
  () => {
    const text = `[${'{"a":1,"b":[1,2]},\n'.repeat(20_000)}]`;
    const document = parseDocument(text);
    const parseTime = measure(() => parseDocument(text));
    let value = 1;
    const editTime = measure(() => {
      for (let i = 0; i < 20; i++) document.setIn([i * 100, 'a'], ++value);
    });
    expect(editTime).toBeLessThan(parseTime * 10);
  },
  TIMEOUT
);

test('what a caller keeps does not hold the text in memory', () => {
  v8.setFlagsFromString('--expose-gc');
  const collectGarbage = vm.runInNewContext('gc') as () => void;
  const measureHeap = (): number => {
    collectGarbage();
    return process.memoryUsage().heapUsed;
  };
  const before = measureHeap();
  const kept = Array.from({ length: 10 }, (_, i) => {
    const padding = '"a longer string", '.repeat(50_000);
    const { inner } = parse(
      `{"p":[${padding}],"inner":{//a comment that is kept\n"a long key ${i}":"a long value"}}`
    ) as {
      inner: unknown;
    };
    return inner;
  });
  expect(measureHeap() - before).toBeLessThan(1_000_000);
  expect(stringify(kept[9])).toBe('{ //a comment that is kept\n  "a long key 9": "a long value"\n}');
});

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
