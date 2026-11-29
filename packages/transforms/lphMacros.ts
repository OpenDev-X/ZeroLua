import type { Chunk, Expression, Statement } from '../frontend/shared/ast.ts';

const UNWRAP_MACROS = new Set([
  'LPH_ENCSTR',
  'LPH_JIT',
  'LPH_JIT_MAX',
  'LPH_NO_VIRTUALIZE',
  'LPH_NO_UPVALUES',
  'ZL_ENCSTR',
  'ZL_JIT',
]);

const TRUE_FLAG_MACROS = new Set(['LPH_OBFUSCATED', 'ZL_OBFUSCATED']);

export function resolveSdkMacros(ast: Chunk): Chunk {
  function walkExpr(expr: Expression, locals: Set<string>): Expression {
    switch (expr.type) {
      case 'Identifier':
        if (!locals.has(expr.name) && TRUE_FLAG_MACROS.has(expr.name)) {
          return { type: 'BooleanLiteral', value: true };
        }
        return expr;
      case 'CallExpression': {
        if (
          expr.base.type === 'Identifier' &&
          !locals.has(expr.base.name) &&
          UNWRAP_MACROS.has(expr.base.name) &&
          expr.arguments.length === 1
        ) {
          return walkExpr(expr.arguments[0], locals);
        }
        return {
          ...expr,
          base: walkExpr(expr.base, locals),
          arguments: expr.arguments.map((a) => walkExpr(a, locals)),
        };
      }
      case 'MethodCallExpression':
        return {
          ...expr,
          base: walkExpr(expr.base, locals),
          arguments: expr.arguments.map((a) => walkExpr(a, locals)),
        };
      case 'ParenthesizedExpression':
        return { ...expr, expression: walkExpr(expr.expression, locals) };
      case 'UnaryExpression':
        return { ...expr, argument: walkExpr(expr.argument, locals) };
      case 'BinaryExpression':
        return {
          ...expr,
          left: walkExpr(expr.left, locals),
          right: walkExpr(expr.right, locals),
        };
      case 'MemberExpression':
        return { ...expr, base: walkExpr(expr.base, locals) };
      case 'IndexExpression':
        return {
          ...expr,
          base: walkExpr(expr.base, locals),
          index: walkExpr(expr.index, locals),
        };
      case 'TableConstructorExpression':
        return {
          ...expr,
          fields: expr.fields.map((f) =>
            f.type === 'TableKey'
              ? { ...f, key: walkExpr(f.key, locals), value: walkExpr(f.value, locals) }
              : { ...f, value: walkExpr(f.value, locals) },
          ),
        };
      case 'FunctionExpression': {
        const fnLocals = new Set(locals);
        for (const p of expr.parameters) {
          if (p.type === 'Identifier') fnLocals.add(p.name);
        }
        return { ...expr, body: walkBlock(expr.body, fnLocals) };
      }
      case 'IfExpression':
        return {
          ...expr,
          clauses: expr.clauses.map((c) => ({
            condition: c.condition ? walkExpr(c.condition, locals) : undefined,
            value: walkExpr(c.value, locals),
          })),
        };
      case 'TypeAssertionExpression':
        return { ...expr, expression: walkExpr(expr.expression, locals) };
      case 'InterpolatedStringLiteral':
        return {
          ...expr,
          parts: expr.parts.map((p) =>
            p.kind === 'expr' && p.expression
              ? { ...p, expression: walkExpr(p.expression, locals) }
              : p,
          ),
        };
      default:
        return expr;
    }
  }

  function walkBlock(stmts: Statement[], parentLocals: Set<string>): Statement[] {
    const locals = new Set(parentLocals);
    return stmts.map((stmt) => {
      switch (stmt.type) {
        case 'LocalStatement': {
          const nextInit = stmt.init.map((e) => walkExpr(e, locals));
          for (const v of stmt.variables) locals.add(v.name);
          return { ...stmt, init: nextInit };
        }
        case 'AssignmentStatement':
          return {
            ...stmt,
            variables: stmt.variables.map((v) => walkExpr(v, locals)),
            init: stmt.init.map((e) => walkExpr(e, locals)),
          };
        case 'CompoundAssignmentStatement':
          return {
            ...stmt,
            variable: walkExpr(stmt.variable, locals),
            value: walkExpr(stmt.value, locals),
          };
        case 'CallStatement':
          return {
            ...stmt,
            expression: walkExpr(stmt.expression, locals) as typeof stmt.expression,
          };
        case 'ReturnStatement':
          return { ...stmt, arguments: stmt.arguments.map((a) => walkExpr(a, locals)) };
        case 'DoStatement':
          return { ...stmt, body: walkBlock(stmt.body, locals) };
        case 'WhileStatement':
          return {
            ...stmt,
            condition: walkExpr(stmt.condition, locals),
            body: walkBlock(stmt.body, locals),
          };
        case 'RepeatStatement': {
          const repLocals = new Set(locals);
          const nextBody = walkBlock(stmt.body, repLocals);
          for (const s of stmt.body) {
            if (s.type === 'LocalStatement') {
              for (const v of s.variables) repLocals.add(v.name);
            }
          }
          return {
            ...stmt,
            body: nextBody,
            condition: walkExpr(stmt.condition, repLocals),
          };
        }
        case 'IfStatement':
          return {
            ...stmt,
            clauses: stmt.clauses.map((c) => ({
              ...c,
              condition: c.condition ? walkExpr(c.condition, locals) : undefined,
              body: walkBlock(c.body, locals),
            })),
          };
        case 'NumericForStatement': {
          const start = walkExpr(stmt.start, locals);
          const end = walkExpr(stmt.end, locals);
          const step = stmt.step ? walkExpr(stmt.step, locals) : undefined;
          const bodyLocals = new Set(locals);
          bodyLocals.add(stmt.variable.name);
          return { ...stmt, start, end, step, body: walkBlock(stmt.body, bodyLocals) };
        }
        case 'GenericForStatement': {
          const iterators = stmt.iterators.map((i) => walkExpr(i, locals));
          const bodyLocals = new Set(locals);
          for (const v of stmt.variables) bodyLocals.add(v.name);
          return { ...stmt, iterators, body: walkBlock(stmt.body, bodyLocals) };
        }
        case 'FunctionDeclaration': {
          if (stmt.isLocal && stmt.identifier?.type === 'Identifier') {
            locals.add(stmt.identifier.name);
          }
          const fnLocals = new Set(locals);
          if (stmt.isMethod) fnLocals.add('self');
          for (const p of stmt.parameters) {
            if (p.type === 'Identifier') fnLocals.add(p.name);
          }
          return { ...stmt, body: walkBlock(stmt.body, fnLocals) };
        }
        default:
          return stmt;
      }
    });
  }

  return {
    ...ast,
    body: walkBlock(ast.body, new Set()),
  };
}
