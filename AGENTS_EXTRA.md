## Maintenance Scope

This package parses, stringifies, and edits JSON with comments and trailing commas while keeping comments, and in documents also formatting. Keep these properties:

- No runtime dependencies, and only a few devDependencies: the package exists to reduce npm supply-chain risk.
- Only standard ECMAScript APIs, so that it runs in Node.js, Bun, browsers, and Cloudflare Workers.
- Parsing takes time linear in the input size.
- Malformed input throws an error with its position instead of being guessed at.
- `parse` leaves values to the `JSON.parse` of the runtime: `src/scan.ts` only takes comments and trailing commas out of the text. This is faster than building values in JavaScript, and the values hold no part of the text in memory. `src/tree.ts` checks the syntax only for errors and documents.
- `stringify` writes every comment that `parse` accepts back, except where `README.md` says otherwise, and never puts one on another element than its own. If that is uncertain, drop the comment instead of guessing. Values never get extra properties for comments.
- An unedited document stringifies to exactly its input. An edit changes only the text it needs to, and comments stay with the elements they belong to, as `README.md` defines.

Do not add JSON5, recovery from malformed text, or a public syntax tree. Name the methods of documents as in `@willbooster/yaml`, and `stringify` as in `@willbooster/toml`.

Do not copy or translate code from other JSON libraries. `test/fixtures/json-test-suite` is a submodule of third-party test data under its own license. Never publish it to npm.
