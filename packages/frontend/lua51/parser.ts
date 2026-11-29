import { createDiagnostic } from '../../core/diagnostics/index.ts';
import type { Diagnostic } from '../../core/types.ts';
import type {
  AssignmentStatement,
  BinaryExpression,
  BreakStatement,
  CallExpression,
  CallStatement,
  Chunk,
  DoStatement,
  EmptyStatement,
  Expression,
  FunctionDeclaration,
  FunctionExpression,
  GenericForStatement,
  Identifier,
  IfClause,
  IfStatement,
  IndexExpression,
  LocalStatement,
  MemberExpression,
  MethodCallExpression,
  NumericForStatement,
  ParenthesizedExpression,
  RepeatStatement,
  ReturnStatement,
  Statement,
  TableConstructorExpression,
  TableField,
  UnaryExpression,
  VarargLiteral,
  WhileStatement,
} from '../shared/ast.ts';
import { lexSource, type Token } from '../shared/lexer.ts';

const BINARY_PRECEDENCE: Record<string, [number, number]> = {
  or: [1, 2],
  and: [3, 4],
  '<': [5, 6],
  '>': [5, 6],
  '<=': [5, 6],
  '>=': [5, 6],
  '~=': [5, 6],
  '==': [5, 6],
  '..': [8, 7], // right-associative
  '+': [9, 10],
  '-': [9, 10],
  '*': [11, 12],
  '/': [11, 12],
  '%': [11, 12],
  '^': [15, 14], // right-associative, tighter than unary
};

const UNARY_PRECEDENCE = 13;

const BLOCK_TERMINATORS = new Set(['end', 'else', 'elseif', 'until']);

export interface ParseResult {
  ast: Chunk;
  diagnostics: Diagnostic[];
}

export function parseLua51(source: string): ParseResult {
  const lexed = lexSource(source, 'lua51');
  const tokens = lexed.tokens;
  const diagnostics: Diagnostic[] = [...lexed.diagnostics];
  let index = 0;

  function current(): Token {
    return tokens[index] ?? tokens[tokens.length - 1];
  }

  function peek(offset = 1): Token {
    return tokens[index + offset] ?? tokens[tokens.length - 1];
  }

  function advance(): Token {
    const tok = current();
    if (tok.type !== 'EOF') index++;
    return tok;
  }

  function isKeyword(kw: string): boolean {
    const tok = current();
    return tok.type === 'Keyword' && tok.value === kw;
  }

  function isPunct(p: string): boolean {
    const tok = current();
    return tok.type === 'Punctuator' && tok.value === p;
  }

  function consumeKeyword(kw: string, message?: string): boolean {
    if (isKeyword(kw)) {
      advance();
      return true;
    }
    const tok = current();
    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_LUA51_EXPECTED_KEYWORD',
        message ?? `Expected keyword "${kw}", got "${tok.value}".`,
        tok.line,
        tok.column,
        'lua51',
      ),
    );
    return false;
  }

  function consumePunct(p: string, message?: string): boolean {
    if (isPunct(p)) {
      advance();
      return true;
    }
    const tok = current();
    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_LUA51_EXPECTED_PUNCT',
        message ?? `Expected "${p}", got "${tok.value}".`,
        tok.line,
        tok.column,
        'lua51',
      ),
    );
    return false;
  }

  function parseIdentifier(): Identifier {
    const tok = current();
    if (tok.type === 'Identifier') {
      advance();
      return {
        type: 'Identifier',
        name: tok.value,
        span: {
          start: { line: tok.line, column: tok.column, offset: tok.offset },
          end: { line: tok.line, column: tok.column + tok.raw.length, offset: tok.endOffset },
        },
      };
    }
    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_LUA51_EXPECTED_IDENTIFIER',
        `Expected identifier, got "${tok.value}".`,
        tok.line,
        tok.column,
        'lua51',
      ),
    );
    advance();
    return { type: 'Identifier', name: '__error__' };
  }

  function parseBlock(): Statement[] {
    const stmts: Statement[] = [];
    while (current().type !== 'EOF' && !(current().type === 'Keyword' && BLOCK_TERMINATORS.has(current().value))) {
      const prevIndex = index;
      const stmt = parseStatement();
      if (stmt) stmts.push(stmt);
      // Optional semicolons between statements
      while (isPunct(';')) advance();
      if (stmt?.type === 'ReturnStatement' || stmt?.type === 'BreakStatement') {
        while (isPunct(';')) advance();
        break;
      }
      if (index === prevIndex) {
        // Error recovery: advance past stuck token
        advance();
      }
    }
    return stmts;
  }

  function parseStatement(): Statement | null {
    const tok = current();

    if (isPunct(';')) {
      advance();
      return { type: 'EmptyStatement' } satisfies EmptyStatement;
    }

    if (isKeyword('local')) return parseLocalStatement();
    if (isKeyword('function')) return parseFunctionDeclaration(false);
    if (isKeyword('return')) return parseReturnStatement();
    if (isKeyword('break')) {
      advance();
      return { type: 'BreakStatement' } satisfies BreakStatement;
    }
    if (isKeyword('do')) {
      advance();
      const body = parseBlock();
      consumeKeyword('end', 'Expected "end" to close "do" block.');
      return { type: 'DoStatement', body } satisfies DoStatement;
    }
    if (isKeyword('while')) {
      advance();
      const condition = parseExpression();
      consumeKeyword('do', 'Expected "do" after "while" condition.');
      const body = parseBlock();
      consumeKeyword('end', 'Expected "end" to close "while" loop.');
      return { type: 'WhileStatement', condition, body } satisfies WhileStatement;
    }
    if (isKeyword('repeat')) {
      advance();
      const body = parseBlock();
      consumeKeyword('until', 'Expected "until" to close "repeat" loop.');
      const condition = parseExpression();
      return { type: 'RepeatStatement', body, condition } satisfies RepeatStatement;
    }
    if (isKeyword('if')) return parseIfStatement();
    if (isKeyword('for')) return parseForStatement();

    return parseAssignmentOrCall();
  }

  function parseLocalStatement(): Statement {
    advance(); // consume 'local'
    if (isKeyword('function')) {
      return parseFunctionDeclaration(true);
    }

    const variables: Identifier[] = [parseIdentifier()];
    while (isPunct(',')) {
      advance();
      variables.push(parseIdentifier());
    }

    const init: Expression[] = [];
    if (isPunct('=')) {
      advance();
      init.push(parseExpression());
      while (isPunct(',')) {
        advance();
        init.push(parseExpression());
      }
    }

    return {
      type: 'LocalStatement',
      variables,
      init,
    } satisfies LocalStatement;
  }

  function parseParameterList(): Array<Identifier | VarargLiteral> {
    const params: Array<Identifier | VarargLiteral> = [];
    consumePunct('(', 'Expected "(" before parameter list.');
    if (!isPunct(')')) {
      while (true) {
        if (current().type === 'VarargLiteral') {
          advance();
          params.push({ type: 'VarargLiteral' });
          break;
        }
        params.push(parseIdentifier());
        if (isPunct(',')) {
          advance();
        } else {
          break;
        }
      }
    }
    consumePunct(')', 'Expected ")" after parameter list.');
    return params;
  }

  function parseFunctionDeclaration(isLocal: boolean): FunctionDeclaration {
    advance(); // consume 'function'
    let identifier: Identifier | MemberExpression | null = null;
    let isMethod = false;

    if (isLocal) {
      identifier = parseIdentifier();
    } else {
      let base: Identifier | MemberExpression = parseIdentifier();
      while (isPunct('.')) {
        advance();
        const prop = parseIdentifier();
        base = {
          type: 'MemberExpression',
          base,
          indexer: '.',
          identifier: prop,
        };
      }
      if (isPunct(':')) {
        advance();
        isMethod = true;
        const method = parseIdentifier();
        base = {
          type: 'MemberExpression',
          base,
          indexer: ':',
          identifier: method,
        };
      }
      identifier = base;
    }

    const parameters = parseParameterList();
    const body = parseBlock();
    consumeKeyword('end', 'Expected "end" to close function declaration.');

    return {
      type: 'FunctionDeclaration',
      identifier,
      isLocal,
      isMethod,
      parameters,
      body,
    };
  }

  function parseReturnStatement(): ReturnStatement {
    advance(); // consume 'return'
    const args: Expression[] = [];
    const tok = current();
    if (
      tok.type !== 'EOF' &&
      !isPunct(';') &&
      !(tok.type === 'Keyword' && BLOCK_TERMINATORS.has(tok.value))
    ) {
      args.push(parseExpression());
      while (isPunct(',')) {
        advance();
        args.push(parseExpression());
      }
    }
    return {
      type: 'ReturnStatement',
      arguments: args,
    };
  }

  function parseIfStatement(): IfStatement {
    advance(); // consume 'if'
    const clauses: IfClause[] = [];

    const firstCond = parseExpression();
    consumeKeyword('then', 'Expected "then" after "if" condition.');
    const firstBody = parseBlock();
    clauses.push({ type: 'IfClause', condition: firstCond, body: firstBody });

    while (isKeyword('elseif')) {
      advance();
      const cond = parseExpression();
      consumeKeyword('then', 'Expected "then" after "elseif" condition.');
      const body = parseBlock();
      clauses.push({ type: 'ElseifClause', condition: cond, body });
    }

    if (isKeyword('else')) {
      advance();
      const body = parseBlock();
      clauses.push({ type: 'ElseClause', body });
    }

    consumeKeyword('end', 'Expected "end" to close "if" statement.');
    return { type: 'IfStatement', clauses };
  }

  function parseForStatement(): NumericForStatement | GenericForStatement {
    advance(); // consume 'for'
    const firstVar = parseIdentifier();

    if (isPunct('=')) {
      advance();
      const start = parseExpression();
      consumePunct(',', 'Expected "," in numeric for loop.');
      const end = parseExpression();
      let step: Expression | undefined;
      if (isPunct(',')) {
        advance();
        step = parseExpression();
      }
      consumeKeyword('do', 'Expected "do" after numeric for range.');
      const body = parseBlock();
      consumeKeyword('end', 'Expected "end" to close numeric for loop.');
      return {
        type: 'NumericForStatement',
        variable: firstVar,
        start,
        end,
        step,
        body,
      };
    }

    const variables: Identifier[] = [firstVar];
    while (isPunct(',')) {
      advance();
      variables.push(parseIdentifier());
    }
    consumeKeyword('in', 'Expected "in" or "=" in for loop.');
    const iterators: Expression[] = [parseExpression()];
    while (isPunct(',')) {
      advance();
      iterators.push(parseExpression());
    }
    consumeKeyword('do', 'Expected "do" after generic for iterators.');
    const body = parseBlock();
    consumeKeyword('end', 'Expected "end" to close generic for loop.');
    return {
      type: 'GenericForStatement',
      variables,
      iterators,
      body,
    };
  }

  function isAssignable(expr: Expression): boolean {
    return (
      expr.type === 'Identifier' ||
      expr.type === 'MemberExpression' ||
      expr.type === 'IndexExpression'
    );
  }

  function parseAssignmentOrCall(): Statement {
    const firstExpr = parseSuffixedExpression();

    if (firstExpr.type === 'CallExpression' || firstExpr.type === 'MethodCallExpression') {
      return {
        type: 'CallStatement',
        expression: firstExpr,
      } satisfies CallStatement;
    }

    const variables: Expression[] = [firstExpr];
    if (!isAssignable(firstExpr)) {
      const tok = current();
      diagnostics.push(
        createDiagnostic(
          'error',
          'ZL_LUA51_INVALID_STATEMENT',
          'Expression is not a valid assignment target or function call.',
          tok.line,
          tok.column,
          'lua51',
        ),
      );
    }

    while (isPunct(',')) {
      advance();
      const nextVar = parseSuffixedExpression();
      if (!isAssignable(nextVar)) {
        const tok = current();
        diagnostics.push(
          createDiagnostic(
            'error',
            'ZL_LUA51_INVALID_ASSIGN_TARGET',
            'Invalid assignment target.',
            tok.line,
            tok.column,
            'lua51',
          ),
        );
      }
      variables.push(nextVar);
    }

    consumePunct('=', 'Expected "=" in assignment statement.');
    const init: Expression[] = [parseExpression()];
    while (isPunct(',')) {
      advance();
      init.push(parseExpression());
    }

    return {
      type: 'AssignmentStatement',
      variables,
      init,
    } satisfies AssignmentStatement;
  }

  function parseExpression(minPrec = 0): Expression {
    let left: Expression;
    const tok = current();

    if (
      (tok.type === 'Keyword' && tok.value === 'not') ||
      (tok.type === 'Punctuator' && (tok.value === '-' || tok.value === '#'))
    ) {
      advance();
      const argument = parseExpression(UNARY_PRECEDENCE);
      left = {
        type: 'UnaryExpression',
        operator: tok.value as 'not' | '-' | '#',
        argument,
      } satisfies UnaryExpression;
    } else {
      left = parseSimpleExpression();
    }

    while (true) {
      const opTok = current();
      const op =
        opTok.type === 'Punctuator' || (opTok.type === 'Keyword' && (opTok.value === 'and' || opTok.value === 'or'))
          ? opTok.value
          : null;
      if (!op || !(op in BINARY_PRECEDENCE)) break;

      const [leftPrec, rightPrec] = BINARY_PRECEDENCE[op];
      if (leftPrec < minPrec) break;

      advance();
      const right = parseExpression(rightPrec);
      left = {
        type: 'BinaryExpression',
        operator: op,
        left,
        right,
      } satisfies BinaryExpression;
    }

    return left;
  }

  function parseSimpleExpression(): Expression {
    const tok = current();

    if (tok.type === 'NumericLiteral') {
      advance();
      return {
        type: 'NumericLiteral',
        value: Number(tok.value),
        raw: tok.raw,
      };
    }

    if (tok.type === 'StringLiteral') {
      advance();
      return {
        type: 'StringLiteral',
        value: tok.value,
        raw: tok.raw,
        quoteStyle: tok.quoteStyle ?? 'double',
      };
    }

    if (tok.type === 'BooleanLiteral') {
      advance();
      return {
        type: 'BooleanLiteral',
        value: tok.value === 'true',
      };
    }

    if (tok.type === 'NilLiteral') {
      advance();
      return { type: 'NilLiteral' };
    }

    if (tok.type === 'VarargLiteral') {
      advance();
      return { type: 'VarargLiteral' };
    }

    if (isKeyword('function')) {
      advance();
      const parameters = parseParameterList();
      const body = parseBlock();
      consumeKeyword('end', 'Expected "end" to close anonymous function.');
      return {
        type: 'FunctionExpression',
        parameters,
        body,
      } satisfies FunctionExpression;
    }

    if (isPunct('{')) {
      return parseTableConstructor();
    }

    return parseSuffixedExpression();
  }

  function parsePrimaryExpression(): Expression {
    const tok = current();
    if (isPunct('(')) {
      advance();
      const expression = parseExpression();
      consumePunct(')', 'Expected ")" to close parenthesized expression.');
      return {
        type: 'ParenthesizedExpression',
        expression,
      } satisfies ParenthesizedExpression;
    }

    if (tok.type === 'Identifier') {
      return parseIdentifier();
    }

    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_LUA51_UNEXPECTED_TOKEN',
        `Unexpected token "${tok.value}" in expression.`,
        tok.line,
        tok.column,
        'lua51',
      ),
    );
    advance();
    return { type: 'NilLiteral' };
  }

  function parseCallArguments(): Expression[] {
    const tok = current();
    if (isPunct('(')) {
      advance();
      const args: Expression[] = [];
      if (!isPunct(')')) {
        args.push(parseExpression());
        while (isPunct(',')) {
          advance();
          args.push(parseExpression());
        }
      }
      consumePunct(')', 'Expected ")" after call arguments.');
      return args;
    }

    if (tok.type === 'StringLiteral') {
      advance();
      return [
        {
          type: 'StringLiteral',
          value: tok.value,
          raw: tok.raw,
          quoteStyle: tok.quoteStyle ?? 'double',
        },
      ];
    }

    if (isPunct('{')) {
      return [parseTableConstructor()];
    }

    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_LUA51_EXPECTED_ARGS',
        `Expected function arguments, got "${tok.value}".`,
        tok.line,
        tok.column,
        'lua51',
      ),
    );
    return [];
  }

  function parseSuffixedExpression(): Expression {
    let expr = parsePrimaryExpression();

    while (true) {
      if (isPunct('.')) {
        advance();
        const identifier = parseIdentifier();
        expr = {
          type: 'MemberExpression',
          base: expr,
          indexer: '.',
          identifier,
        } satisfies MemberExpression;
      } else if (isPunct('[')) {
        advance();
        const idxExpr = parseExpression();
        consumePunct(']', 'Expected "]" after index expression.');
        expr = {
          type: 'IndexExpression',
          base: expr,
          index: idxExpr,
        } satisfies IndexExpression;
      } else if (isPunct(':')) {
        advance();
        const method = parseIdentifier();
        const args = parseCallArguments();
        expr = {
          type: 'MethodCallExpression',
          base: expr,
          method,
          arguments: args,
        } satisfies MethodCallExpression;
      } else if (isPunct('(') || isPunct('{') || current().type === 'StringLiteral') {
        const args = parseCallArguments();
        expr = {
          type: 'CallExpression',
          base: expr,
          arguments: args,
        } satisfies CallExpression;
      } else {
        break;
      }
    }

    return expr;
  }

  function parseTableConstructor(): TableConstructorExpression {
    consumePunct('{', 'Expected "{" to start table constructor.');
    const fields: TableField[] = [];

    while (!isPunct('}') && current().type !== 'EOF') {
      if (isPunct('[')) {
        advance();
        const key = parseExpression();
        consumePunct(']', 'Expected "]" after table key expression.');
        consumePunct('=', 'Expected "=" after table key.');
        const value = parseExpression();
        fields.push({ type: 'TableKey', key, value });
      } else if (current().type === 'Identifier' && peek(1).type === 'Punctuator' && peek(1).value === '=') {
        const key = parseIdentifier();
        consumePunct('=');
        const value = parseExpression();
        fields.push({ type: 'TableKeyString', key, value });
      } else {
        const value = parseExpression();
        fields.push({ type: 'TableValue', value });
      }

      if (isPunct(',') || isPunct(';')) {
        advance();
      } else {
        break;
      }
    }

    consumePunct('}', 'Expected "}" to close table constructor.');
    return {
      type: 'TableConstructorExpression',
      fields,
    };
  }

  const body = parseBlock();
  if (current().type !== 'EOF') {
    const tok = current();
    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_LUA51_TRAILING_TOKENS',
        `Unexpected token "${tok.value}" after chunk end.`,
        tok.line,
        tok.column,
        'lua51',
      ),
    );
  }

  return {
    ast: {
      type: 'Chunk',
      target: 'lua51',
      body,
      comments: lexed.comments,
    },
    diagnostics,
  };
}
