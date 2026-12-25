## Maintenance Scope

This package parses and edits JSON with comments and trailing commas while keeping comments and formatting. Keep these properties:

- No runtime dependencies, and only a few devDependencies: the package exists to reduce npm supply-chain risk.
- Only standard ECMAScript APIs, so that it runs in Node.js, Bun, browsers, and Cloudflare Workers.
- Parsing takes time linear in the input size.
- Malformed input throws an error with its position instead of being guessed at.
- An unedited document stringifies to exactly its input. An edit changes only the text it needs to, and comments stay with the elements they belong to, as `README.md` defines.

Do not add JSON5, a serializer without a document, recovery from malformed text, or a public syntax tree. Name the methods of documents as in `@willbooster/yaml`.

Do not copy or translate code from other JSON libraries. `test/fixtures/json-test-suite` is a submodule of third-party test data under its own license. Never publish it to npm.
