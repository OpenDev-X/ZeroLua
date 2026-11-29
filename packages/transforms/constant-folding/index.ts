import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type { Chunk, Expression, Statement } from '../../frontend/shared/ast.ts';

function isPureLiteral(expr: Expression): boolean {
  return (
    expr.type === 'NumericLiteral' ||
    expr.type === 'StringLiteral' ||
    expr.type === 'BooleanLiteral' ||
    expr.type === 'NilLiteral'
  );
}

function foldExpr(expr: Expression, ctx: TransformContext): Expression {
  switch (expr.type) {
    case 'ParenthesizedExpression': {
      const inner = foldExpr(expr.expression, ctx);
      if (isPureLiteral(inner)) {
        ctx.stats.foldedConstants++;
        return inner;
      }
      return { ...expr, expression: inner };
    }

    case 'UnaryExpression': {
      const arg = foldExpr(expr.argument, ctx);
      if (expr.operator === '-' && arg.type === 'NumericLiteral' && Number.isFinite(arg.value)) {
        const val = -arg.value;
        ctx.stats.foldedConstants++;
        return { type: 'NumericLiteral', value: val, raw: String(val) };
      }
      if (expr.operator === 'not') {
        if (arg.type === 'BooleanLiteral') {
          ctx.stats.foldedConstants++;
          return { type: 'BooleanLiteral', value: !arg.value };
        }
        if (arg.type === 'NilLiteral') {
          ctx.stats.foldedConstants++;
          return { type: 'BooleanLiteral', value: true };
        }
        if (arg.type === 'NumericLiteral' || arg.type === 'StringLiteral') {
          ctx.stats.foldedConstants++;
          return { type: 'BooleanLiteral', value: false };
        }
      }
      if (expr.operator === '#' && arg.type === 'StringLiteral') {
        const len = Buffer.byteLength(arg.value, 'utf8');
        ctx.stats.foldedConstants++;
        return { type: 'NumericLiteral', value: len, raw: String(len) };
      }
      return { ...expr, argument: arg };
    }

    case 'BinaryExpression': {
      const left = foldExpr(expr.left, ctx);
      const right = foldExpr(expr.right, ctx);

      if (left.type === 'NumericLiteral' && right.type === 'NumericLiteral') {
        const a = left.value;
        const b = right.value;
        let foldedNum: number | null = null;
        let foldedBool: boolean | null = null;

        switch (expr.operator) {
          case '+':
            foldedNum = a + b;
            break;
          case '-':
            foldedNum = a - b;
            break;
          case '*':
            foldedNum = a * b;
            break;
          case '/':
            if (b !== 0) foldedNum = a / b;
            break;
          case '//':
            if (b !== 0) foldedNum = Math.floor(a / b);
            break;
          case '%':
            if (b !== 0) foldedNum = a - Math.floor(a / b) * b;
            break;
          case '^':
            foldedNum = Math.pow(a, b);
            break;
          case '==':
            foldedBool = a === b;
            break;
          case '~=':
            foldedBool = a !== b;
            break;
          case '<':
            foldedBool = a < b;
            break;
          case '<=':
            foldedBool = a <= b;
            break;
          case '>':
            foldedBool = a > b;
            break;
          case '>=':
            foldedBool = a >= b;
            break;
        }

        if (foldedNum !== null && Number.isFinite(foldedNum)) {
          ctx.stats.foldedConstants++;
          return { type: 'NumericLiteral', value: foldedNum, raw: String(foldedNum) };
        }
        if (foldedBool !== null) {
          ctx.stats.foldedConstants++;
          return { type: 'BooleanLiteral', value: foldedBool };
        }
      }

      if (
        expr.operator === '..' &&
        left.type === 'StringLiteral' &&
        right.type === 'StringLiteral'
      ) {
        const combined = left.value + right.value;
        ctx.stats.foldedConstants++;
        return {
          type: 'StringLiteral',
          value: combined,
          raw: JSON.stringify(combined),
          quoteStyle: left.quoteStyle === 'single' ? 'single' : 'double',
        };
      }

      return { ...expr, left, right };
    }

    case 'TableConstructorExpression':
      return {
        ...expr,
        fields: expr.fields.map((f) => {
          if (f.type === 'TableKey') {
            return { ...f, key: foldExpr(f.key, ctx), value: foldExpr(f.value, ctx) };
          }
          return { ...f, value: foldExpr(f.value, ctx) };
        }),
      };

    case 'CallExpression':
      return {
        ...expr,
        base: foldExpr(expr.base, ctx),
        arguments: expr.arguments.map((a) => foldExpr(a, ctx)),
      };

    case 'MethodCallExpression':
      return {
        ...expr,
        base: foldExpr(expr.base, ctx),
        arguments: expr.arguments.map((a) => foldExpr(a, ctx)),
      };

    case 'MemberExpression':
      return { ...expr, base: foldExpr(expr.base, ctx) };

    case 'IndexExpression':
      return { ...expr, base: foldExpr(expr.base, ctx), index: foldExpr(expr.index, ctx) };

    case 'FunctionExpression':
      return { ...expr, body: foldBlock(expr.body, ctx) };

    case 'IfExpression':
      return {
        ...expr,
        clauses: expr.clauses.map((c) => ({
          condition: c.condition ? foldExpr(c.condition, ctx) : undefined,
          value: foldExpr(c.value, ctx),
        })),
      };

    default:
      return expr;
  }
}

function foldBlock(stmts: Statement[], ctx: TransformContext): Statement[] {
  return stmts.map((stmt) => foldStatement(stmt, ctx));
}

function foldStatement(stmt: Statement, ctx: TransformContext): Statement {
  switch (stmt.type) {
    case 'LocalStatement':
      return { ...stmt, init: stmt.init.map((e) => foldExpr(e, ctx)) };
    case 'AssignmentStatement':
      return {
        ...stmt,
        variables: stmt.variables.map((v) => foldExpr(v, ctx)),
        init: stmt.init.map((e) => foldExpr(e, ctx)),
      };
    case 'CompoundAssignmentStatement':
      return { ...stmt, variable: foldExpr(stmt.variable, ctx), value: foldExpr(stmt.value, ctx) };
    case 'CallStatement':
      return { ...stmt, expression: foldExpr(stmt.expression, ctx) as typeof stmt.expression };
    case 'ReturnStatement':
      return { ...stmt, arguments: stmt.arguments.map((a) => foldExpr(a, ctx)) };
    case 'DoStatement':
      return { ...stmt, body: foldBlock(stmt.body, ctx) };
    case 'WhileStatement':
      return { ...stmt, condition: foldExpr(stmt.condition, ctx), body: foldBlock(stmt.body, ctx) };
    case 'RepeatStatement':
      return { ...stmt, body: foldBlock(stmt.body, ctx), condition: foldExpr(stmt.condition, ctx) };
    case 'IfStatement':
      return {
        ...stmt,
        clauses: stmt.clauses.map((c) => ({
          ...c,
          condition: c.condition ? foldExpr(c.condition, ctx) : undefined,
          body: foldBlock(c.body, ctx),
        })),
      };
    case 'NumericForStatement':
      return {
        ...stmt,
        start: foldExpr(stmt.start, ctx),
        end: foldExpr(stmt.end, ctx),
        step: stmt.step ? foldExpr(stmt.step, ctx) : undefined,
        body: foldBlock(stmt.body, ctx),
      };
    case 'GenericForStatement':
      return {
        ...stmt,
        iterators: stmt.iterators.map((i) => foldExpr(i, ctx)),
        body: foldBlock(stmt.body, ctx),
      };
    case 'FunctionDeclaration':
      return { ...stmt, body: foldBlock(stmt.body, ctx) };
    default:
      return stmt;
  }
}

export const constantFoldingPlugin: TransformPlugin = {
  id: 'constant-folding',
  name: 'Safe Constant Folding',
  priority: 'P1',
  supportedTargets: ['lua51', 'luau'],
  description: 'Simplifies pure literal arithmetic, boolean, and string-concatenation expressions without altering side effects.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.constantFolding;
  },
  run(ast: Chunk, ctx: TransformContext): TransformPassResult {
    const before = ctx.stats.foldedConstants;
    const nextAst: Chunk = {
      ...ast,
      body: foldBlock(ast.body, ctx),
    };
    return {
      ast: nextAst,
      applied: ctx.stats.foldedConstants > before,
      diagnostics: [],
    };
  },
};
