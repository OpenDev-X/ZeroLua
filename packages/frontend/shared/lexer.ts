import { createDiagnostic } from '../../core/diagnostics/index.ts';
import type { Diagnostic, LanguageTarget } from '../../core/types.ts';
import type { CommentNode } from './ast.ts';

export type TokenType =
  | 'Identifier'
  | 'Keyword'
  | 'NumericLiteral'
  | 'StringLiteral'
  | 'InterpolatedString'
  | 'BooleanLiteral'
  | 'NilLiteral'
  | 'VarargLiteral'
  | 'Punctuator'
  | 'EOF';

export interface InterpolatedSegment {
  kind: 'text' | 'expr';
  value: string;
  line: number;
  column: number;
}

export interface Token {
  type: TokenType;
  value: string;
  raw: string;
  line: number;
  column: number;
  offset: number;
  endOffset: number;
  quoteStyle?: 'single' | 'double' | 'long';
  interpolatedSegments?: InterpolatedSegment[];
}

export const LUA51_KEYWORDS = new Set([
  'and',
  'break',
  'do',
  'else',
  'elseif',
  'end',
  'false',
  'for',
  'function',
  'if',
  'in',
  'local',
  'nil',
  'not',
  'or',
  'repeat',
  'return',
  'then',
  'true',
  'until',
  'while',
]);

export interface LexerResult {
  tokens: Token[];
  comments: CommentNode[];
  diagnostics: Diagnostic[];
}

function isAlpha(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isHexDigit(ch: string): boolean {
  return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

function isAlphaNum(ch: string): boolean {
  return isAlpha(ch) || isDigit(ch);
}

export function lexSource(source: string, target: LanguageTarget): LexerResult {
  const tokens: Token[] = [];
  const comments: CommentNode[] = [];
  const diagnostics: Diagnostic[] = [];

  const len = source.length;
  let pos = 0;
  let line = 1;
  let col = 1;

  function peek(offset = 0): string {
    return pos + offset < len ? source[pos + offset] : '';
  }

  function advance(count = 1): void {
    for (let i = 0; i < count; i++) {
      if (pos >= len) return;
      if (source[pos] === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
      pos++;
    }
  }

  function matchLongBracketStart(): number {
    if (peek() !== '[') return -1;
    let eq = 0;
    while (peek(1 + eq) === '=') {
      eq++;
    }
    if (peek(1 + eq) === '[') {
      return eq;
    }
    return -1;
  }

  function readLongBracketContent(eqCount: number, startLine: number, startCol: number): string | null {
    advance(2 + eqCount); // skip [=*\[
    if (peek() === '\r' && peek(1) === '\n') {
      advance(2);
    } else if (peek() === '\n') {
      advance(1);
    }

    const start = pos;
    const closing = ']' + '='.repeat(eqCount) + ']';
    while (pos < len) {
      if (source.startsWith(closing, pos)) {
        const content = source.slice(start, pos);
        advance(closing.length);
        return content;
      }
      advance(1);
    }

    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_LEX_UNTERMINATED_LONG_BRACKET',
        'Unterminated long bracket literal or comment.',
        startLine,
        startCol,
        target,
      ),
    );
    return null;
  }

  function readQuotedString(quote: "'" | '"', startLine: number, startCol: number): { value: string; raw: string } {
    const rawStart = pos;
    advance(1);
    let value = '';
    let closed = false;

    while (pos < len) {
      const ch = peek();
      if (ch === quote) {
        advance(1);
        closed = true;
        break;
      }
      if (ch === '\n' || ch === '\r') {
        diagnostics.push(
          createDiagnostic(
            'error',
            'ZL_LEX_UNTERMINATED_STRING',
            'Unfinished string literal before newline.',
            startLine,
            startCol,
            target,
          ),
        );
        break;
      }
      if (ch === '\\') {
        advance(1);
        const esc = peek();
        if (esc === '') break;
        switch (esc) {
          case 'a':
            value += '\x07';
            advance(1);
            break;
          case 'b':
            value += '\b';
            advance(1);
            break;
          case 'f':
            value += '\f';
            advance(1);
            break;
          case 'n':
            value += '\n';
            advance(1);
            break;
          case 'r':
            value += '\r';
            advance(1);
            break;
          case 't':
            value += '\t';
            advance(1);
            break;
          case 'v':
            value += '\v';
            advance(1);
            break;
          case '\\':
            value += '\\';
            advance(1);
            break;
          case '"':
            value += '"';
            advance(1);
            break;
          case "'":
            value += "'";
            advance(1);
            break;
          case '\n':
            value += '\n';
            advance(1);
            break;
          case '\r':
            if (peek(1) === '\n') advance(2);
            else advance(1);
            value += '\n';
            break;
          case 'z':
            if (target === 'luau') {
              advance(1);
              while (pos < len && /\s/.test(peek())) advance(1);
            } else {
              value += 'z';
              advance(1);
            }
            break;
          case 'x':
            if (target === 'luau' && isHexDigit(peek(1)) && isHexDigit(peek(2))) {
              const hex = source.slice(pos + 1, pos + 3);
              value += String.fromCharCode(parseInt(hex, 16));
              advance(3);
            } else {
              value += 'x';
              advance(1);
            }
            break;
          case 'u':
            if (target === 'luau' && peek(1) === '{') {
              let endIdx = pos + 2;
              while (endIdx < len && source[endIdx] !== '}' && isHexDigit(source[endIdx])) {
                endIdx++;
              }
              if (endIdx < len && source[endIdx] === '}' && endIdx > pos + 2) {
                const cp = parseInt(source.slice(pos + 2, endIdx), 16);
                if (cp <= 0x10ffff) {
                  value += String.fromCodePoint(cp);
                }
                advance(endIdx - pos + 1);
                break;
              }
            }
            value += 'u';
            advance(1);
            break;
          default:
            if (isDigit(esc)) {
              let digits = esc;
              advance(1);
              if (isDigit(peek())) {
                digits += peek();
                advance(1);
                if (isDigit(peek())) {
                  digits += peek();
                  advance(1);
                }
              }
              const code = parseInt(digits, 10);
              value += String.fromCharCode(code & 0xff);
            } else {
              value += esc;
              advance(1);
            }
            break;
        }
      } else {
        value += ch;
        advance(1);
      }
    }

    if (!closed && pos >= len) {
      diagnostics.push(
        createDiagnostic(
          'error',
          'ZL_LEX_UNTERMINATED_STRING',
          'Unterminated string literal at end of input.',
          startLine,
          startCol,
          target,
        ),
      );
    }

    return { value, raw: source.slice(rawStart, pos) };
  }

  function readInterpolatedString(startLine: number, startCol: number): Token {
    const startOffset = pos;
    advance(1); // skip `
    const segments: InterpolatedSegment[] = [];
    let currentText = '';
    let closed = false;

    while (pos < len) {
      const ch = peek();
      if (ch === '`') {
        if (currentText.length > 0) {
          segments.push({ kind: 'text', value: currentText, line, column: col });
        }
        advance(1);
        closed = true;
        break;
      }
      if (ch === '\\') {
        advance(1);
        const esc = peek();
        if (esc === 'n') {
          currentText += '\n';
          advance(1);
        } else if (esc === 't') {
          currentText += '\t';
          advance(1);
        } else if (esc === 'r') {
          currentText += '\r';
          advance(1);
        } else if (esc === '{' || esc === '}' || esc === '`' || esc === '\\') {
          currentText += esc;
          advance(1);
        } else if (esc !== '') {
          currentText += esc;
          advance(1);
        }
        continue;
      }
      if (ch === '{') {
        if (currentText.length > 0) {
          segments.push({ kind: 'text', value: currentText, line, column: col });
          currentText = '';
        }
        const exprLine = line;
        const exprCol = col;
        advance(1); // skip {
        let depth = 1;
        const exprStart = pos;
        while (pos < len && depth > 0) {
          const inner = peek();
          if (inner === '{') depth++;
          else if (inner === '}') depth--;
          if (depth === 0) break;
          if (inner === '"' || inner === "'") {
            readQuotedString(inner, line, col);
          } else {
            advance(1);
          }
        }
        const exprCode = source.slice(exprStart, pos);
        if (peek() === '}') {
          advance(1);
        } else {
          diagnostics.push(
            createDiagnostic(
              'error',
              'ZL_LEX_UNTERMINATED_INTERPOLATION',
              'Unterminated interpolation expression in backtick string.',
              exprLine,
              exprCol,
              target,
            ),
          );
        }
        segments.push({ kind: 'expr', value: exprCode, line: exprLine, column: exprCol });
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        diagnostics.push(
          createDiagnostic(
            'error',
            'ZL_LEX_UNTERMINATED_STRING',
            'Unfinished interpolated string before newline.',
            startLine,
            startCol,
            target,
          ),
        );
        break;
      }
      currentText += ch;
      advance(1);
    }

    if (!closed && pos >= len) {
      diagnostics.push(
        createDiagnostic(
          'error',
          'ZL_LEX_UNTERMINATED_STRING',
          'Unterminated interpolated string at end of input.',
          startLine,
          startCol,
          target,
        ),
      );
    }

    return {
      type: 'InterpolatedString',
      value: source.slice(startOffset, pos),
      raw: source.slice(startOffset, pos),
      line: startLine,
      column: startCol,
      offset: startOffset,
      endOffset: pos,
      interpolatedSegments: segments,
    };
  }

  function readNumber(startLine: number, startCol: number): Token {
    const startOffset = pos;
    let isHex = false;
    let isBin = false;

    if (peek() === '0' && (peek(1) === 'x' || peek(1) === 'X')) {
      isHex = true;
      advance(2);
      while (isHexDigit(peek()) || (target === 'luau' && peek() === '_')) {
        advance(1);
      }
      if (target === 'luau' && peek() === '.' && isHexDigit(peek(1))) {
        advance(1);
        while (isHexDigit(peek()) || peek() === '_') advance(1);
      }
      if (target === 'luau' && (peek() === 'p' || peek() === 'P')) {
        advance(1);
        if (peek() === '+' || peek() === '-') advance(1);
        while (isDigit(peek()) || peek() === '_') advance(1);
      }
    } else if (target === 'luau' && peek() === '0' && (peek(1) === 'b' || peek(1) === 'B')) {
      isBin = true;
      advance(2);
      while (peek() === '0' || peek() === '1' || peek() === '_') {
        advance(1);
      }
    } else {
      while (isDigit(peek()) || (target === 'luau' && peek() === '_')) {
        advance(1);
      }
      if (peek() === '.' && peek(1) !== '.') {
        advance(1);
        while (isDigit(peek()) || (target === 'luau' && peek() === '_')) {
          advance(1);
        }
      }
      if (peek() === 'e' || peek() === 'E') {
        advance(1);
        if (peek() === '+' || peek() === '-') advance(1);
        if (!isDigit(peek())) {
          diagnostics.push(
            createDiagnostic(
              'error',
              'ZL_LEX_MALFORMED_NUMBER',
              'Malformed numeric exponent.',
              startLine,
              startCol,
              target,
            ),
          );
        }
        while (isDigit(peek()) || (target === 'luau' && peek() === '_')) {
          advance(1);
        }
      }
    }

    const raw = source.slice(startOffset, pos);
    const clean = raw.replace(/_/g, '');
    let numericValue = 0;
    if (isBin) {
      numericValue = parseInt(clean.slice(2), 2);
    } else if (isHex && !clean.includes('.') && !clean.includes('p') && !clean.includes('P')) {
      numericValue = parseInt(clean, 16);
    } else {
      numericValue = Number(clean);
    }

    return {
      type: 'NumericLiteral',
      value: Number.isNaN(numericValue) ? clean : String(numericValue),
      raw,
      line: startLine,
      column: startCol,
      offset: startOffset,
      endOffset: pos,
    };
  }

  while (pos < len) {
    const ch = peek();

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      advance(1);
      continue;
    }

    const startLine = line;
    const startCol = col;
    const startOffset = pos;

    // Comments
    if (ch === '-' && peek(1) === '-') {
      advance(2);
      const eqCount = matchLongBracketStart();
      if (eqCount >= 0) {
        const content = readLongBracketContent(eqCount, startLine, startCol);
        comments.push({
          type: 'Comment',
          value: content ?? '',
          isLong: true,
          span: {
            start: { line: startLine, column: startCol, offset: startOffset },
            end: { line, column: col, offset: pos },
          },
        });
      } else {
        const cStart = pos;
        while (pos < len && peek() !== '\n' && peek() !== '\r') {
          advance(1);
        }
        comments.push({
          type: 'Comment',
          value: source.slice(cStart, pos),
          isLong: false,
          span: {
            start: { line: startLine, column: startCol, offset: startOffset },
            end: { line, column: col, offset: pos },
          },
        });
      }
      continue;
    }

    // Long string [[...]]
    const longEq = matchLongBracketStart();
    if (longEq >= 0) {
      const content = readLongBracketContent(longEq, startLine, startCol);
      tokens.push({
        type: 'StringLiteral',
        value: content ?? '',
        raw: source.slice(startOffset, pos),
        line: startLine,
        column: startCol,
        offset: startOffset,
        endOffset: pos,
        quoteStyle: 'long',
      });
      continue;
    }

    // Quoted strings
    if (ch === '"' || ch === "'") {
      const { value, raw } = readQuotedString(ch, startLine, startCol);
      tokens.push({
        type: 'StringLiteral',
        value,
        raw,
        line: startLine,
        column: startCol,
        offset: startOffset,
        endOffset: pos,
        quoteStyle: ch === "'" ? 'single' : 'double',
      });
      continue;
    }

    // Luau interpolated string
    if (ch === '`') {
      if (target !== 'luau') {
        diagnostics.push(
          createDiagnostic(
            'error',
            'ZL_LEX_LUAU_ONLY_BACKTICK',
            'Interpolated backtick strings are only valid in Luau, not Lua 5.1.',
            startLine,
            startCol,
            target,
          ),
        );
        advance(1);
        continue;
      }
      tokens.push(readInterpolatedString(startLine, startCol));
      continue;
    }

    // Numbers
    if (isDigit(ch) || (ch === '.' && isDigit(peek(1)))) {
      tokens.push(readNumber(startLine, startCol));
      continue;
    }

    // Identifiers and keywords
    if (isAlpha(ch)) {
      while (isAlphaNum(peek())) {
        advance(1);
      }
      const word = source.slice(startOffset, pos);
      let type: TokenType = 'Identifier';
      if (word === 'true' || word === 'false') {
        type = 'BooleanLiteral';
      } else if (word === 'nil') {
        type = 'NilLiteral';
      } else if (LUA51_KEYWORDS.has(word)) {
        type = 'Keyword';
      }
      tokens.push({
        type,
        value: word,
        raw: word,
        line: startLine,
        column: startCol,
        offset: startOffset,
        endOffset: pos,
      });
      continue;
    }

    // Multi-char punctuators (ordered longest first)
    const three = source.slice(pos, pos + 3);
    const two = source.slice(pos, pos + 2);

    if (three === '...') {
      advance(3);
      tokens.push({
        type: 'VarargLiteral',
        value: '...',
        raw: '...',
        line: startLine,
        column: startCol,
        offset: startOffset,
        endOffset: pos,
      });
      continue;
    }

    if (target === 'luau' && (three === '//=' || three === '..=')) {
      advance(3);
      tokens.push({
        type: 'Punctuator',
        value: three,
        raw: three,
        line: startLine,
        column: startCol,
        offset: startOffset,
        endOffset: pos,
      });
      continue;
    }

    const lua51Two = ['==', '~=', '<=', '>=', '..'];
    const luauTwo = ['+=', '-=', '*=', '/=', '%=', '^=', '//', '::', '->'];

    if (lua51Two.includes(two) || (target === 'luau' && luauTwo.includes(two))) {
      advance(2);
      tokens.push({
        type: 'Punctuator',
        value: two,
        raw: two,
        line: startLine,
        column: startCol,
        offset: startOffset,
        endOffset: pos,
      });
      continue;
    }

    const singlePunct = '+-*/%^#=<>{}[]();:,.';
    const luauExtraSingle = '|&?@';
    if (singlePunct.includes(ch) || (target === 'luau' && luauExtraSingle.includes(ch))) {
      advance(1);
      tokens.push({
        type: 'Punctuator',
        value: ch,
        raw: ch,
        line: startLine,
        column: startCol,
        offset: startOffset,
        endOffset: pos,
      });
      continue;
    }

    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_LEX_UNEXPECTED_CHAR',
        `Unexpected character "${ch}".`,
        startLine,
        startCol,
        target,
      ),
    );
    advance(1);
  }

  tokens.push({
    type: 'EOF',
    value: '<eof>',
    raw: '',
    line,
    column: col,
    offset: pos,
    endOffset: pos,
  });

  return { tokens, comments, diagnostics };
}
