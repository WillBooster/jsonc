import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, expect, test } from 'vitest';

const rootDirPath = path.resolve(import.meta.dirname, '../..');
const consumerDirPath = path.join(rootDirPath, '.tmp/test-package');

const PROGRAM = `
const document = parseDocument('{"a":1}// b');
document.set('a', [2]);
process.stdout.write(document + JSON.stringify(parse('[1,]')) + stringify(parse('[/**/]')));
try {
  parse('"');
} catch (error) {
  process.stdout.write(String(error instanceof JsoncParseError));
}
`;
const PROGRAM_OUTPUT = '{"a":[2]}// b[1][ /**/ ]true';

beforeAll(() => {
  const packageDirPath = path.join(consumerDirPath, 'node_modules/@willbooster/jsonc');
  fs.rmSync(consumerDirPath, { force: true, recursive: true });
  fs.mkdirSync(packageDirPath, { recursive: true });
  // Without a package.json here, the package would resolve to the repository instead of the unpacked files.
  fs.writeFileSync(path.join(consumerDirPath, 'package.json'), '{"type":"module"}');
  run('bun', ['run', 'build'], rootDirPath);
  run('bun', ['pm', 'pack', '--ignore-scripts', '--filename', path.join(consumerDirPath, 'package.tgz')], rootDirPath);
  run('tar', ['-xzf', 'package.tgz', '-C', packageDirPath, '--strip-components=1'], consumerDirPath);
}, 120_000);

afterAll(() => {
  fs.rmSync(consumerDirPath, { force: true, recursive: true });
});

test.each(['node', 'bun'])('the published package runs in %s as ESM and CommonJS', (runtime) => {
  const names = '{ JsoncParseError, parse, parseDocument, stringify }';
  fs.writeFileSync(path.join(consumerDirPath, 'main.mjs'), `import ${names} from '@willbooster/jsonc';${PROGRAM}`);
  fs.writeFileSync(path.join(consumerDirPath, 'main.cjs'), `const ${names} = require('@willbooster/jsonc');${PROGRAM}`);
  expect(run(runtime, ['main.mjs'], consumerDirPath)).toBe(PROGRAM_OUTPUT);
  expect(run(runtime, ['main.cjs'], consumerDirPath)).toBe(PROGRAM_OUTPUT);
});

test('the published types resolve', () => {
  fs.writeFileSync(
    path.join(consumerDirPath, 'types.ts'),
    `import type { JsoncComment, JsoncDocument, JsoncPath, ParseOptions, StringifyOptions } from '@willbooster/jsonc';
import { parse, parseDocument, stringify } from '@willbooster/jsonc';

const options: ParseOptions = { allowTrailingComma: false, uniqueKeys: true };
const path = ['a', 0] as const satisfies JsoncPath;
export const document: JsoncDocument = parseDocument('{}', options);
const stringifyOptions: StringifyOptions = { indent: 4 };
export const text: string = stringify({}, stringifyOptions);
export const comments: JsoncComment[] = document.getComments(path);
// @ts-expect-error -- The value is unknown until it is validated.
export const value: object = parse('{}');
`
  );
  typeCheck('types.ts');
});

test('the source uses only standard ECMAScript APIs', () => {
  typeCheck(path.join(rootDirPath, 'src/index.ts'));
});

function typeCheck(filePath: string): void {
  fs.writeFileSync(
    path.join(consumerDirPath, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        noEmit: true,
        strict: true,
        types: [],
        lib: ['es2023'],
        target: 'es2023',
        module: 'nodenext',
      },
      files: [filePath],
    })
  );
  run('bun', ['check', '--no-script', '--project', 'tsconfig.json'], consumerDirPath);
}

function run(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}
