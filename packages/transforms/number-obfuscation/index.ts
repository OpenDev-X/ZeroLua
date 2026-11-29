import crypto from 'node:crypto';
import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type { Chunk, Expression, Statement } from '../../frontend/shared/ast.ts';

const MAX_OBF_NUMBERS = 80;
const DEEP_OBF_THRESHOLD = 24;

function obfuscateInteger(value: number, depth = 0, allowDeep = true): Expression {
  const maxMode = depth === 0 && allowDeep ? 4 : 3;
  const mode = crypto.randomInt(0, maxMode);

  const sub = (n: number): Expression =>
    allowDeep && depth < 1 && Math.abs(n) <= 500_000
      ? obfuscateInteger(n, depth + 1, allowDeep)
      : { type: 'NumericLiteral', value: n, raw: String(n) };

  if (mode === 0) {
    const offset = crypto.randomInt(11, 250);
    const leftVal = value + offset;
    return {
      type: 'ParenthesizedExpression',
      expression: {
        type: 'BinaryExpression',
        operator: '-',
        left: sub(leftVal),
        right: sub(offset),
      },
    };
  }

  if (mode === 1) {
    const k = crypto.randomInt(2, 17);
    const q = Math.trunc(value / k);
    const rem = value - q * k;
    const mulExpr: Expression = {
      type: 'BinaryExpression',
      operator: '*',
      left: sub(q),
      right: sub(k),
    };
    if (rem === 0) {
      return { type: 'ParenthesizedExpression', expression: mulExpr };
    }
    return {
      type: 'ParenthesizedExpression',
      expression: {
        type: 'BinaryExpression',
        operator: rem >= 0 ? '+' : '-',
        left: mulExpr,
        right: sub(Math.abs(rem)),
      },
    };
  }

  if (mode === 2) {
    // Zero-allocation balanced sum/difference identity
    const shift = crypto.randomInt(19, 179);
    return {
      type: 'ParenthesizedExpression',
      expression: {
        type: 'BinaryExpression',
        operator: '+',
        left: sub(value - shift),
        right: sub(shift),
      },
    };
  }

  // Mode 3: Opaque algebraic true ternary `(cond and realExpr or decoyExpr)`
  const m = crypto.randomInt(5, 31);
  const sq = m * m;
  const decoy = value + crypto.randomInt(17, 193);
  const cond: Expression = {
    type: 'BinaryExpression',
    operator: '==',
    left: {
      type: 'ParenthesizedExpression',
      expression: {
        type: 'BinaryExpression',
        operator: '-',
        left: {
          type: 'BinaryExpression',
          operator: '*',
          left: { type: 'NumericLiteral', value: m, raw: String(m) },
          right: { type: 'NumericLiteral', value: m, raw: String(m) },
        },
        right: { type: 'NumericLiteral', value: sq, raw: String(sq) },
      },
    },
    right: { type: 'NumericLiteral', value: 0, raw: '0' },
  };
  return {
    type: 'ParenthesizedExpression',
    expression: {
      type: 'BinaryExpression',
      operator: 'or',
      left: {
        type: 'BinaryExpression',
        operator: 'and',
        left: cond,
        right: sub(value),
      },
      right: { type: 'NumericLiteral', value: decoy, raw: String(decoy) },
    },
  };
}

export const numberObfuscationPlugin: TransformPlugin = {
  id: 'number-obfuscation',
  name: 'Arithmetic Number Obfuscation',
  priority: 'P1',
  supportedTargets: ['lua51', 'luau'],
  description: 'Replaces integer literals with zero-allocation multi-strategy arithmetic and opaque ternary expressions.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.numberObfuscation;
  },
  run(ast: Chunk, ctx: TransformContext): TransformPassResult {
    const before = ctx.stats.obfuscatedNumbers;
    let count = 0;

    function visitExpr(expr: Expression): Expression {
      switch (expr.type) {
        case 'NumericLiteral':
          if (
            count < MAX_OBF_NUMBERS &&
            Number.isSafeInteger(expr.value) &&
            Math.abs(expr.value) <= 1_000_000
          ) {
            const allowDeep = count < DEEP_OBF_THRESHOLD;
            count++;
            ctx.stats.obfuscatedNumbers++;
            return obfuscateInteger(expr.value, 0, allowDeep);
          }
          return expr;
        case 'ParenthesizedExpression':
          return { ...expr, expression: visitExpr(expr.expression) };
        case 'UnaryExpression':
          // Avoid wrapping negative literals double-deep if argument is NumericLiteral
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
      applied: ctx.stats.obfuscatedNumbers > before,
      diagnostics: [],
    };
  },
};
