import crypto from 'node:crypto';
import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type { Chunk, Expression, Statement } from '../../frontend/shared/ast.ts';

function splitStringLiteral(value: string, quoteStyle: 'single' | 'double' | 'long'): Expression | null {
  if (value.length < 4 || quoteStyle === 'long') return null;

  const targetParts = Math.min(4, Math.max(2, Math.ceil(value.length / 8)));
  const minStep = Math.max(1, Math.floor(value.length / targetParts));
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < value.length) {
    const remaining = value.length - cursor;
    if (chunks.length >= targetParts - 1 || remaining <= 3) {
      chunks.push(value.slice(cursor));
      break;
    }
    const maxLen = Math.min(minStep + 2, remaining - 1);
    const low = Math.min(minStep, maxLen);
    const len = low + crypto.randomInt(0, maxLen - low + 1);
    chunks.push(value.slice(cursor, cursor + len));
    cursor += len;
  }

  if (chunks.length < 2) return null;

  let expr: Expression = {
    type: 'StringLiteral',
    value: chunks[0],
    raw: JSON.stringify(chunks[0]),
    quoteStyle,
  };

  for (let i = 1; i < chunks.length; i++) {
    expr = {
      type: 'BinaryExpression',
      operator: '..',
      left: expr,
      right: {
        type: 'StringLiteral',
        value: chunks[i],
        raw: JSON.stringify(chunks[i]),
        quoteStyle,
      },
    };
  }

  return {
    type: 'ParenthesizedExpression',
    expression: expr,
  };
}

export const splitStringsPlugin: TransformPlugin = {
  id: 'split-strings',
  name: 'Split Strings',
  priority: 'P1',
  supportedTargets: ['lua51', 'luau'],
  description: 'Splits string literals into randomized concatenated chunks to disrupt plain-text string extraction.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.splitStrings;
  },
  run(ast: Chunk, _ctx: TransformContext): TransformPassResult {
    let changed = false;

    function visitExpr(expr: Expression): Expression {
      switch (expr.type) {
        case 'StringLiteral': {
          if (expr.isByteEncoded || expr.value.length > 180) {
            return expr;
          }
          const split = splitStringLiteral(expr.value, expr.quoteStyle);
          if (split) {
            changed = true;
            return split;
          }
          return expr;
        }
        case 'ParenthesizedExpression':
          return { ...expr, expression: visitExpr(expr.expression) };
        case 'UnaryExpression':
          return { ...expr, argument: visitExpr(expr.argument) };
        case 'BinaryExpression':
          return { ...expr, left: visitExpr(expr.left), right: visitExpr(expr.right) };
        case 'MemberExpression':
          return { ...expr, base: visitExpr(expr.base) };
        case 'IndexExpression':
          return { ...expr, base: visitExpr(expr.base), index: visitExpr(expr.index) };
        case 'CallExpression':
          return {
            ...expr,
            base: visitExpr(expr.base),
            arguments: expr.arguments.map(visitExpr),
          };
        case 'MethodCallExpression':
          return {
            ...expr,
            base: visitExpr(expr.base),
            arguments: expr.arguments.map(visitExpr),
          };
        case 'TableConstructorExpression':
          return {
            ...expr,
            fields: expr.fields.map((f) =>
              f.type === 'TableKey'
                ? { ...f, key: visitExpr(f.key), value: visitExpr(f.value) }
                : { ...f, value: visitExpr(f.value) },
            ),
          };
        case 'FunctionExpression':
          return { ...expr, body: visitBlock(expr.body) };
        case 'IfExpression':
          return {
            ...expr,
            clauses: expr.clauses.map((c) => ({
              condition: c.condition ? visitExpr(c.condition) : undefined,
              value: visitExpr(c.value),
            })),
          };
        case 'TypeAssertionExpression':
          return { ...expr, expression: visitExpr(expr.expression) };
        case 'InterpolatedStringLiteral':
          return {
            ...expr,
            parts: expr.parts.map((p) =>
              p.kind === 'expr' && p.expression ? { ...p, expression: visitExpr(p.expression) } : p,
            ),
          };
        default:
          return expr;
      }
    }

    function visitBlock(stmts: Statement[]): Statement[] {
      return stmts.map((stmt) => {
        switch (stmt.type) {
          case 'LocalStatement':
            return { ...stmt, init: stmt.init.map(visitExpr) };
          case 'AssignmentStatement':
            return { ...stmt, variables: stmt.variables.map(visitExpr), init: stmt.init.map(visitExpr) };
          case 'CompoundAssignmentStatement':
            return { ...stmt, variable: visitExpr(stmt.variable), value: visitExpr(stmt.value) };
          case 'CallStatement':
            return { ...stmt, expression: visitExpr(stmt.expression) as typeof stmt.expression };
          case 'ReturnStatement':
            return { ...stmt, arguments: stmt.arguments.map(visitExpr) };
          case 'DoStatement':
            return { ...stmt, body: visitBlock(stmt.body) };
          case 'WhileStatement':
            return { ...stmt, condition: visitExpr(stmt.condition), body: visitBlock(stmt.body) };
          case 'RepeatStatement':
            return { ...stmt, body: visitBlock(stmt.body), condition: visitExpr(stmt.condition) };
          case 'IfStatement':
            return {
              ...stmt,
              clauses: stmt.clauses.map((c) => ({
                ...c,
                condition: c.condition ? visitExpr(c.condition) : undefined,
                body: visitBlock(c.body),
              })),
            };
          case 'NumericForStatement':
            return {
              ...stmt,
              start: visitExpr(stmt.start),
              end: visitExpr(stmt.end),
              step: stmt.step ? visitExpr(stmt.step) : undefined,
              body: visitBlock(stmt.body),
            };
          case 'GenericForStatement':
            return {
              ...stmt,
              iterators: stmt.iterators.map(visitExpr),
              body: visitBlock(stmt.body),
            };
          case 'FunctionDeclaration':
            return { ...stmt, body: visitBlock(stmt.body) };
          default:
            return stmt;
        }
      });
    }

    const nextBody = visitBlock(ast.body);
    return {
      ast: { ...ast, body: nextBody },
      applied: changed,
      diagnostics: [],
    };
  },
};
