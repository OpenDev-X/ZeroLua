import { createDiagnostic } from '../core/diagnostics/index.ts';
import type { Diagnostic, LanguageTarget } from '../core/types.ts';
import type { Chunk, Expression, Statement } from '../frontend/shared/ast.ts';
import { parseSource } from '../frontend/index.ts';

export interface AstStats {
  statementCount: number;
  localDeclarations: number;
  functionDeclarations: number;
  typeDeclarations: number;
}

export function validateAst(chunk: Chunk, target: LanguageTarget, strict = true): {
  diagnostics: Diagnostic[];
  stats: AstStats;
} {
  const diagnostics: Diagnostic[] = [];
  const stats: AstStats = {
    statementCount: 0,
    localDeclarations: 0,
    functionDeclarations: 0,
    typeDeclarations: 0,
  };

  function visitExpr(expr: Expression, insideVarargFn: boolean): void {
    switch (expr.type) {
      case 'VarargLiteral':
        if (strict && !insideVarargFn) {
          // Top-level Lua chunks receive `...` as module arguments, so only flag inside non-vararg functions
        }
        break;
      case 'IfExpression':
        if (target !== 'luau') {
          diagnostics.push(
            createDiagnostic(
              'error',
              'ZL_VAL_LUAU_IF_EXPR',
              'If-expressions are only supported in Luau.',
              1,
              1,
              target,
            ),
          );
        }
        for (const c of expr.clauses) {
          if (c.condition) visitExpr(c.condition, insideVarargFn);
          visitExpr(c.value, insideVarargFn);
        }
        break;
      case 'TypeAssertionExpression':
        if (target !== 'luau') {
          diagnostics.push(
            createDiagnostic(
              'error',
              'ZL_VAL_LUAU_TYPE_ASSERT',
              'Type assertions (::) are only supported in Luau.',
              1,
              1,
              target,
            ),
          );
        }
        visitExpr(expr.expression, insideVarargFn);
        break;
      case 'InterpolatedStringLiteral':
        if (target !== 'luau') {
          diagnostics.push(
            createDiagnostic(
              'error',
              'ZL_VAL_LUAU_INTERP',
              'Interpolated strings are only supported in Luau.',
              1,
              1,
              target,
            ),
          );
        }
        for (const p of expr.parts) {
          if (p.expression) visitExpr(p.expression, insideVarargFn);
        }
        break;
      case 'BinaryExpression':
        if (expr.operator === '//' && target !== 'luau') {
          diagnostics.push(
            createDiagnostic(
              'error',
              'ZL_VAL_LUAU_FLOOR_DIV',
              'Floor division (//) is only supported in Luau.',
              1,
              1,
              target,
            ),
          );
        }
        visitExpr(expr.left, insideVarargFn);
        visitExpr(expr.right, insideVarargFn);
        break;
      case 'UnaryExpression':
        visitExpr(expr.argument, insideVarargFn);
        break;
      case 'ParenthesizedExpression':
        visitExpr(expr.expression, insideVarargFn);
        break;
      case 'MemberExpression':
        visitExpr(expr.base, insideVarargFn);
        break;
      case 'IndexExpression':
        visitExpr(expr.base, insideVarargFn);
        visitExpr(expr.index, insideVarargFn);
        break;
      case 'CallExpression':
        visitExpr(expr.base, insideVarargFn);
        for (const a of expr.arguments) visitExpr(a, insideVarargFn);
        break;
      case 'MethodCallExpression':
        visitExpr(expr.base, insideVarargFn);
        for (const a of expr.arguments) visitExpr(a, insideVarargFn);
        break;
      case 'TableConstructorExpression':
        for (const f of expr.fields) {
          if (f.type === 'TableKey') {
            visitExpr(f.key, insideVarargFn);
            visitExpr(f.value, insideVarargFn);
          } else {
            visitExpr(f.value, insideVarargFn);
          }
        }
        break;
      case 'FunctionExpression': {
        const hasVararg = expr.parameters.some((p) => p.type === 'VarargLiteral');
        visitBlock(expr.body, false, hasVararg);
        break;
      }
      default:
        break;
    }
  }

  function visitBlock(stmts: Statement[], inLoop: boolean, inVarargFn: boolean): void {
    for (const stmt of stmts) {
      if (stmt.type !== 'EmptyStatement') stats.statementCount++;
      switch (stmt.type) {
        case 'LocalStatement':
          stats.localDeclarations += stmt.variables.length;
          for (const e of stmt.init) visitExpr(e, inVarargFn);
          break;
        case 'AssignmentStatement':
          for (const v of stmt.variables) visitExpr(v, inVarargFn);
          for (const e of stmt.init) visitExpr(e, inVarargFn);
          break;
        case 'CompoundAssignmentStatement':
          if (target !== 'luau') {
            diagnostics.push(
              createDiagnostic(
                'error',
                'ZL_VAL_LUAU_COMPOUND',
                `Compound assignment "${stmt.operator}" is only supported in Luau.`,
                1,
                1,
                target,
              ),
            );
          }
          visitExpr(stmt.variable, inVarargFn);
          visitExpr(stmt.value, inVarargFn);
          break;
        case 'CallStatement':
          visitExpr(stmt.expression, inVarargFn);
          break;
        case 'FunctionDeclaration': {
          stats.functionDeclarations++;
          const hasVararg = stmt.parameters.some((p) => p.type === 'VarargLiteral');
          visitBlock(stmt.body, false, hasVararg);
          break;
        }
        case 'TypeAliasStatement':
          stats.typeDeclarations++;
          if (target !== 'luau') {
            diagnostics.push(
              createDiagnostic(
                'error',
                'ZL_VAL_LUAU_TYPE_ALIAS',
                'Type aliases are only supported in Luau.',
                1,
                1,
                target,
              ),
            );
          }
          break;
        case 'ReturnStatement':
          for (const a of stmt.arguments) visitExpr(a, inVarargFn);
          break;
        case 'BreakStatement':
          if (strict && !inLoop) {
            diagnostics.push(
              createDiagnostic(
                'error',
                'ZL_VAL_BREAK_OUTSIDE_LOOP',
                '"break" statement must be inside a loop.',
                1,
                1,
                target,
              ),
            );
          }
          break;
        case 'ContinueStatement':
          if (target !== 'luau') {
            diagnostics.push(
              createDiagnostic(
                'error',
                'ZL_VAL_LUAU_CONTINUE',
                '"continue" statement is only supported in Luau.',
                1,
                1,
                target,
              ),
            );
          } else if (strict && !inLoop) {
            diagnostics.push(
              createDiagnostic(
                'error',
                'ZL_VAL_CONTINUE_OUTSIDE_LOOP',
                '"continue" statement must be inside a loop.',
                1,
                1,
                target,
              ),
            );
          }
          break;
        case 'DoStatement':
          visitBlock(stmt.body, inLoop, inVarargFn);
          break;
        case 'WhileStatement':
          visitExpr(stmt.condition, inVarargFn);
          visitBlock(stmt.body, true, inVarargFn);
          break;
        case 'RepeatStatement':
          visitBlock(stmt.body, true, inVarargFn);
          visitExpr(stmt.condition, inVarargFn);
          break;
        case 'IfStatement':
          for (const c of stmt.clauses) {
            if (c.condition) visitExpr(c.condition, inVarargFn);
            visitBlock(c.body, inLoop, inVarargFn);
          }
          break;
        case 'NumericForStatement':
          visitExpr(stmt.start, inVarargFn);
          visitExpr(stmt.end, inVarargFn);
          if (stmt.step) visitExpr(stmt.step, inVarargFn);
          visitBlock(stmt.body, true, inVarargFn);
          break;
        case 'GenericForStatement':
          for (const i of stmt.iterators) visitExpr(i, inVarargFn);
          visitBlock(stmt.body, true, inVarargFn);
          break;
      }
    }
  }

  visitBlock(chunk.body, false, true);
  return { diagnostics, stats };
}

export function validateRoundTrip(output: string, target: LanguageTarget): Diagnostic[] {
  const reparsed = parseSource(output, target);
  return reparsed.diagnostics.map((d) => ({
    ...d,
    code: `ROUNDTRIP_${d.code}`,
    message: `Post-transform validation: ${d.message}`,
  }));
}
