import { attachComments } from './comments.js';
import { createError } from './error.js';
import { scan } from './scan.js';
import type { ParseOptions } from './tree.js';
import { parseTree } from './tree.js';

/**
 * Parses JSON that may have comments, trailing commas, and a leading byte order mark. `stringify` writes the comments of
 * the returned objects and arrays back.
 *
 * @throws {JsoncParseError} if the text is malformed, holds no value, or is nested more than 1000 levels deep.
 */
export function parse(text: string, options?: ParseOptions): unknown {
  if (options?.uniqueKeys) parseTree(text, options);
  const { commented, json } = scan(text, options?.allowTrailingComma ?? true);
  let value: unknown;
  try {
    if (json === undefined) throw new SyntaxError('Malformed JSONC');
    value = JSON.parse(json);
  } catch (error) {
    // Only the tree parser knows what is wrong and where.
    if (parseTree(text, options)) throw error;
    throw createError(text, text.length, 'Expected a value but the text ended');
  }
  if (commented.length > 0) attachComments(text, value, commented);
  return value;
}
