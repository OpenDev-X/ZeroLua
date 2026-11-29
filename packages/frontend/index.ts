import type { LanguageTarget } from '../core/types.ts';
import { parseLua51, type ParseResult } from './lua51/parser.ts';
import { parseLuau } from './luau/parser.ts';

export * from './shared/ast.ts';
export * from './shared/lexer.ts';
export { parseLua51 } from './lua51/parser.ts';
export { parseLuau } from './luau/parser.ts';

export function parseSource(source: string, target: LanguageTarget): ParseResult {
  if (target === 'luau') {
    return parseLuau(source);
  }
  return parseLua51(source);
}
