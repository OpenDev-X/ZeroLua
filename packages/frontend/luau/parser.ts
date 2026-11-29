import { createDiagnostic } from '../../core/diagnostics/index.ts';
import type { Diagnostic } from '../../core/types.ts';
import type {
  AssignmentStatement,
  BinaryExpression,
  BreakStatement,
  CallExpression,
  CallStatement,
  Chunk,
  CompoundAssignmentStatement,
  CompoundOperator,
  ContinueStatement,
  DoStatement,
  EmptyStatement,
  Expression,
  FunctionDeclaration,
  FunctionExpression,
  GenericForStatement,
  Identifier,
  IfClause,
  IfExpression,
  IfStatement,
  IndexExpression,
  InterpolatedStringLiteral,
  InterpolatedStringPart,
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
  TypeAliasStatement,
  TypeAnnotationNode,
  TypeAssertionExpression,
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
  '//': [11, 12],
  '%': [11, 12],
  '^': [15, 14], // right-associative, tighter than unary
};

const COMPOUND_OPS = new Set<CompoundOperator>(['+=', '-=', '*=', '/=', '//=', '%=', '^=', '..=']);
const UNARY_PRECEDENCE = 13;
const BLOCK_TERMINATORS = new Set(['end', 'else', 'elseif', 'until']);

export interface ParseResult {
  ast: Chunk;
  diagnostics: Diagnostic[];
}

export function parseLuau(source: string): ParseResult {
  const lexed = lexSource(source, 'luau');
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

  function isContextualKeyword(kw: string): boolean {
    const tok = current();
    return tok.type === 'Identifier' && tok.value === kw;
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
        'ZL_LUAU_EXPECTED_KEYWORD',
        message ?? `Expected keyword "${kw}", got "${tok.value}".`,
        tok.line,
        tok.column,
        'luau',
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
        'ZL_LUAU_EXPECTED_PUNCT',
        message ?? `Expected "${p}", got "${tok.value}".`,
        tok.line,
        tok.column,
        'luau',
      ),
    );
    return false;
  }

  function parseIdentifier(allowTypeAnnotation = false): Identifier {
    const tok = current();
    let id: Identifier;
    if (tok.type === 'Identifier') {
      advance();
      id = {
        type: 'Identifier',
        name: tok.value,
        span: {
          start: { line: tok.line, column: tok.column, offset: tok.offset },
          end: { line: tok.line, column: tok.column + tok.raw.length, offset: tok.endOffset },
        },
      };
    } else {
      diagnostics.push(
        createDiagnostic(
          'error',
          'ZL_LUAU_EXPECTED_IDENTIFIER',
          `Expected identifier, got "${tok.value}".`,
          tok.line,
          tok.column,
          'luau',
        ),
      );
      advance();
      id = { type: 'Identifier', name: '__error__' };
    }

    if (allowTypeAnnotation && isPunct(':')) {
      advance();
      id.typeAnnotation = parseTypeAnnotation();
    }
    return id;
  }

  /**
   * Parses a balanced Luau type expression (handles unions, intersections,
   * generics, tuple types, function types `() -> T`, and table types `{ ... }`).
   */
  function parseTypeAnnotation(stopAtAssignment = false): TypeAnnotationNode {
    const parts: string[] = [];
    let parenDepth = 0;
    let braceDepth = 0;
    let angleDepth = 0;
    let bracketDepth = 0;

    const CONTINUATION_TOKENS = new Set(['|', '&', '->', '.', '<', ':', 'typeof']);

    while (current().type !== 'EOF') {
      const tok = current();
      const val = tok.value;

      if (parenDepth === 0 && braceDepth === 0 && angleDepth === 0 && bracketDepth === 0) {
        if (stopAtAssignment && tok.type === 'Punctuator' && val === '=') break;
        if (
          tok.type === 'Punctuator' &&
          (val === ',' || val === ')' || val === ';' || val === '=' || val === '@')
        ) {
          break;
        }
        if (
          tok.type === 'Keyword' &&
          (val === 'do' ||
            val === 'then' ||
            val === 'end' ||
            val === 'else' ||
            val === 'elseif' ||
            val === 'in' ||
            val === 'until' ||
            val === 'local' ||
            val === 'function' ||
            val === 'return' ||
            val === 'if' ||
            val === 'for' ||
            val === 'while' ||
            val === 'repeat')
        ) {
          break;
        }
        if (
          parts.length > 0 &&
          !CONTINUATION_TOKENS.has(parts[parts.length - 1])
        ) {
          const isPostfixTypeOp =
            tok.type === 'Punctuator' &&
            (val === '|' || val === '&' || val === '->' || val === '?' || val === '.' || val === '<');
          if (!isPostfixTypeOp) {
            break;
          }
        }
      }

      if (val === '(') parenDepth++;
      else if (val === ')' && parenDepth > 0) parenDepth--;
      else if (val === '{') braceDepth++;
      else if (val === '}' && braceDepth > 0) braceDepth--;
      else if (val === '<') angleDepth++;
      else if (val === '>' && angleDepth > 0) angleDepth--;
      else if (val === '[') bracketDepth++;
      else if (val === ']' && bracketDepth > 0) bracketDepth--;

      parts.push(tok.raw || tok.value);
      advance();

      if (
        parenDepth === 0 &&
        braceDepth === 0 &&
        angleDepth === 0 &&
        bracketDepth === 0
      ) {
        const prev = parts[parts.length - 1];
        const next = current();
        const nextIsCombinator =
          next.type === 'Punctuator' &&
          (next.value === '|' ||
            next.value === '&' ||
            next.value === '->' ||
            next.value === '?' ||
            next.value === '.' ||
            next.value === '<');

        if (!CONTINUATION_TOKENS.has(prev) && !nextIsCombinator) {
          break;
        }
      }
    }

    return {
      type: 'TypeAnnotation',
      raw: parts
        .join(' ')
        .replace(/\s*([.<>[\]()?])\s*/g, '$1')
        .replace(/\s*:\s*/g, ': ')
        .replace(/\s*,\s*/g, ', ')
        .replace(/\s*->\s*/g, ' -> ')
        .replace(/\s*\|\s*/g, ' | ')
        .replace(/\s*&\s*/g, ' & ')
        .trim(),
    };
  }

  function parseGenericList(): string | undefined {
    if (!isPunct('<')) return undefined;
    let depth = 0;
    const parts: string[] = [];
    while (current().type !== 'EOF') {
      const tok = current();
      if (tok.value === '<') depth++;
      else if (tok.value === '>') depth--;
      parts.push(tok.raw || tok.value);
      advance();
      if (depth === 0) break;
    }
    return parts.join('').replace(/,/g, ', ');
  }

  function parseBlock(): Statement[] {
    const stmts: Statement[] = [];
    while (current().type !== 'EOF' && !(current().type === 'Keyword' && BLOCK_TERMINATORS.has(current().value))) {
      const prevIndex = index;
      const stmt = parseStatement();
      if (stmt) stmts.push(stmt);
      while (isPunct(';')) advance();
      if (
        stmt?.type === 'ReturnStatement' ||
        stmt?.type === 'BreakStatement' ||
        stmt?.type === 'ContinueStatement'
      ) {
        while (isPunct(';')) advance();
        break;
      }
      if (index === prevIndex) {
        advance();
      }
    }
    return stmts;
  }

  function parseStatement(): Statement | null {
    if (isPunct(';')) {
      advance();
      return { type: 'EmptyStatement' } satisfies EmptyStatement;
    }

    // Luau attributes: @native, @checked, etc.
    const attributes: string[] = [];
    while (isPunct('@')) {
      advance();
      if (current().type === 'Identifier') {
        attributes.push(current().value);
        advance();
      }
    }

    if (attributes.length > 0) {
      if (isKeyword('local') && peek(1).type === 'Keyword' && peek(1).value === 'function') {
        advance();
        return parseFunctionDeclaration(true, attributes);
      }
      if (isKeyword('function')) {
        return parseFunctionDeclaration(false, attributes);
      }
      const tok = current();
      diagnostics.push(
        createDiagnostic(
          'error',
          'ZL_LUAU_ATTRIBUTE_TARGET',
          'Attributes can only precede function declarations in Luau.',
          tok.line,
          tok.column,
          'luau',
        ),
      );
    }

    // Luau `export type Name = ...`
    if (isContextualKeyword('export') && peek(1).type === 'Identifier' && peek(1).value === 'type') {
      advance();
      return parseTypeAliasStatement(true);
    }

    // Luau `type Name = ...` (only when followed by Identifier and `<` or `=`)
    if (
      isContextualKeyword('type') &&
      peek(1).type === 'Identifier' &&
      (peek(2).value === '=' || peek(2).value === '<')
    ) {
      return parseTypeAliasStatement(false);
    }

    // Luau `continue` (only when not used as variable assignment / call)
    if (
      isContextualKeyword('continue') &&
      peek(1).value !== '=' &&
      peek(1).value !== '(' &&
      peek(1).value !== '.' &&
      peek(1).value !== ':' &&
      peek(1).value !== '['
    ) {
      advance();
      return { type: 'ContinueStatement' } satisfies ContinueStatement;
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

  function parseTypeAliasStatement(exported: boolean): TypeAliasStatement {
    advance(); // consume 'type'
    const nameTok = parseIdentifier(false);
    const generics = parseGenericList();
    consumePunct('=', 'Expected "=" in type alias declaration.');
    const def = parseTypeAnnotation(false);
    return {
      type: 'TypeAliasStatement',
      exported,
      name: nameTok.name,
      generics,
      definition: def.raw,
    };
  }

  function parseLocalStatement(): Statement {
    advance(); // consume 'local'
    if (isKeyword('function')) {
      return parseFunctionDeclaration(true);
    }

    const variables: Identifier[] = [parseIdentifier(true)];
    while (isPunct(',')) {
      advance();
      variables.push(parseIdentifier(true));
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
          let typeAnnotation: TypeAnnotationNode | undefined;
          if (isPunct(':')) {
            advance();
            typeAnnotation = parseTypeAnnotation();
          }
          params.push({ type: 'VarargLiteral', typeAnnotation });
          break;
        }
        params.push(parseIdentifier(true));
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

  function parseFunctionDeclaration(isLocal: boolean, attributes?: string[]): FunctionDeclaration {
    advance(); // consume 'function'
    let identifier: Identifier | MemberExpression | null = null;
    let isMethod = false;

    if (isLocal) {
      identifier = parseIdentifier(false);
    } else {
      let base: Identifier | MemberExpression = parseIdentifier(false);
      while (isPunct('.')) {
        advance();
        const prop = parseIdentifier(false);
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
        const method = parseIdentifier(false);
        base = {
          type: 'MemberExpression',
          base,
          indexer: ':',
          identifier: method,
        };
      }
      identifier = base;
    }

    const generics = parseGenericList();
    const parameters = parseParameterList();
    let returnType: TypeAnnotationNode | undefined;
    if (isPunct(':')) {
      advance();
      returnType = parseTypeAnnotation();
    }
    const body = parseBlock();
    consumeKeyword('end', 'Expected "end" to close function declaration.');

    return {
      type: 'FunctionDeclaration',
      identifier,
      isLocal,
      isMethod,
      generics,
      attributes: attributes && attributes.length > 0 ? attributes : undefined,
      parameters,
      returnType,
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
    return { type: 'ReturnStatement', arguments: args };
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
    const firstVar = parseIdentifier(true);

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
      variables.push(parseIdentifier(true));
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

    // Luau compound assignment: x += 1
    if (
      current().type === 'Punctuator' &&
      COMPOUND_OPS.has(current().value as CompoundOperator)
    ) {
      const op = advance().value as CompoundOperator;
      if (!isAssignable(firstExpr)) {
        const tok = current();
        diagnostics.push(
          createDiagnostic(
            'error',
            'ZL_LUAU_INVALID_COMPOUND_TARGET',
            'Invalid compound assignment target.',
            tok.line,
            tok.column,
            'luau',
          ),
        );
      }
      const value = parseExpression();
      return {
        type: 'CompoundAssignmentStatement',
        operator: op,
        variable: firstExpr,
        value,
      } satisfies CompoundAssignmentStatement;
    }

    const variables: Expression[] = [firstExpr];
    if (!isAssignable(firstExpr)) {
      const tok = current();
      diagnostics.push(
        createDiagnostic(
          'error',
          'ZL_LUAU_INVALID_STATEMENT',
          'Expression is not a valid assignment target or function call.',
          tok.line,
          tok.column,
          'luau',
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
            'ZL_LUAU_INVALID_ASSIGN_TARGET',
            'Invalid assignment target.',
            tok.line,
            tok.column,
            'luau',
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

    // Luau inline type assertion: expr :: Type
    while (isPunct('::')) {
      advance();
      const typeAnnotation = parseTypeAnnotation();
      left = {
        type: 'TypeAssertionExpression',
        expression: left,
        typeAnnotation,
      } satisfies TypeAssertionExpression;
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

  function parseIfExpression(): IfExpression {
    advance(); // consume 'if'
    const clauses: Array<{ condition?: Expression; value: Expression }> = [];

    const cond = parseExpression();
    consumeKeyword('then', 'Expected "then" in if-expression.');
    const val = parseExpression();
    clauses.push({ condition: cond, value: val });

    while (isKeyword('elseif')) {
      advance();
      const eCond = parseExpression();
      consumeKeyword('then', 'Expected "then" in elseif-expression.');
      const eVal = parseExpression();
      clauses.push({ condition: eCond, value: eVal });
    }

    consumeKeyword('else', 'Expected "else" in Luau if-expression.');
    const elseVal = parseExpression();
    clauses.push({ value: elseVal });

    return { type: 'IfExpression', clauses };
  }

  function parseInterpolatedExpression(tok: Token): InterpolatedStringLiteral {
    const parts: InterpolatedStringPart[] = [];
    for (const seg of tok.interpolatedSegments ?? []) {
      if (seg.kind === 'text') {
        parts.push({ kind: 'text', text: seg.value });
      } else {
        const sub = parseLuau(`return ${seg.value}`);
        diagnostics.push(...sub.diagnostics);
        const first = sub.ast.body[0];
        const expr =
          first?.type === 'ReturnStatement' && first.arguments[0]
            ? first.arguments[0]
            : ({ type: 'NilLiteral' } as const);
        parts.push({ kind: 'expr', expression: expr });
      }
    }
    return { type: 'InterpolatedStringLiteral', parts };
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

    if (tok.type === 'InterpolatedString') {
      advance();
      return parseInterpolatedExpression(tok);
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

    if (isKeyword('if')) {
      return parseIfExpression();
    }

    if (isKeyword('function')) {
      advance();
      const generics = parseGenericList();
      const parameters = parseParameterList();
      let returnType: TypeAnnotationNode | undefined;
      if (isPunct(':')) {
        advance();
        returnType = parseTypeAnnotation();
      }
      const body = parseBlock();
      consumeKeyword('end', 'Expected "end" to close anonymous function.');
      return {
        type: 'FunctionExpression',
        generics,
        parameters,
        returnType,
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
      return parseIdentifier(false);
    }

    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_LUAU_UNEXPECTED_TOKEN',
        `Unexpected token "${tok.value}" in expression.`,
        tok.line,
        tok.column,
        'luau',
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
        'ZL_LUAU_EXPECTED_ARGS',
        `Expected function arguments, got "${tok.value}".`,
        tok.line,
        tok.column,
        'luau',
      ),
    );
    return [];
  }

  function parseSuffixedExpression(): Expression {
    let expr = parsePrimaryExpression();

    while (true) {
      if (isPunct('.')) {
        advance();
        const identifier = parseIdentifier(false);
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
        const method = parseIdentifier(false);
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
        const key = parseIdentifier(false);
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
        'ZL_LUAU_TRAILING_TOKENS',
        `Unexpected token "${tok.value}" after chunk end.`,
        tok.line,
        tok.column,
        'luau',
      ),
    );
  }

  return {
    ast: {
      type: 'Chunk',
      target: 'luau',
      body,
      comments: lexed.comments,
    },
    diagnostics,
  };
}
