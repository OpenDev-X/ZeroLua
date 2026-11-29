import crypto from 'node:crypto';
import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type { Chunk, Expression, IfStatement, LocalStatement, Statement } from '../../frontend/shared/ast.ts';

function makeOpaqueCondition(expectedTrue: boolean): Expression {
  const a = crypto.randomInt(7, 43);
  const b = crypto.randomInt(3, 19);
  const prod = a * b;
  return {
    type: 'BinaryExpression',
    operator: expectedTrue ? '==' : '~=',
    left: {
      type: 'ParenthesizedExpression',
      expression: {
        type: 'BinaryExpression',
        operator: '-',
        left: {
          type: 'ParenthesizedExpression',
          expression: {
            type: 'BinaryExpression',
            operator: '*',
            left: { type: 'NumericLiteral', value: a, raw: String(a) },
            right: { type: 'NumericLiteral', value: b, raw: String(b) },
          },
        },
        right: { type: 'NumericLiteral', value: prod, raw: String(prod) },
      },
    },
    right: { type: 'NumericLiteral', value: 0, raw: '0' },
  };
}

function makeDecoyStatements(id: number): Statement[] {
  const x = crypto.randomInt(12, 99);
  const y = crypto.randomInt(15, 89);
  const z = crypto.randomInt(3, 45);
  const v1 = `__zl_junk_${id}_a`;
  const v2 = `__zl_junk_${id}_b`;

  const s1: LocalStatement = {
    type: 'LocalStatement',
    variables: [{ type: 'Identifier', name: v1 }],
    init: [{ type: 'NumericLiteral', value: x, raw: String(x) }],
  };
  const s2: LocalStatement = {
    type: 'LocalStatement',
    variables: [{ type: 'Identifier', name: v2 }],
    init: [
      {
        type: 'BinaryExpression',
        operator: '+',
        left: {
          type: 'BinaryExpression',
          operator: '*',
          left: { type: 'Identifier', name: v1 },
          right: { type: 'NumericLiteral', value: y, raw: String(y) },
        },
        right: { type: 'NumericLiteral', value: z, raw: String(z) },
      },
    ],
  };

  return [s1, s2];
}

function makeDecoyBranch(id: number): IfStatement {
  return {
    type: 'IfStatement',
    clauses: [
      {
        type: 'IfClause',
        condition: makeOpaqueCondition(false),
        body: makeDecoyStatements(id),
      },
    ],
  };
}

function makeOpaqueTrueDiamond(stmt: Statement, id: number): IfStatement {
  return {
    type: 'IfStatement',
    clauses: [
      {
        type: 'IfClause',
        condition: makeOpaqueCondition(true),
        body: [stmt],
      },
      {
        type: 'ElseClause',
        body: makeDecoyStatements(id),
      },
    ],
  };
}

export const deadCodePlugin: TransformPlugin = {
  id: 'dead-code',
  name: 'Opaque Dead-Code Insertion',
  priority: 'P1',
  supportedTargets: ['lua51', 'luau'],
  description:
    'Inserts Hercules-style unreachable opaque-predicate decoy blocks and opaque-true diamond guards to complicate static CFG recovery.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.deadCode;
  },
  run(ast: Chunk, ctx: TransformContext): TransformPassResult {
    let counter = 0;
    const before = ctx.stats.deadBranchesInserted;
    const isVmActive = ctx.stats.vmVirtualizedChunks > 0;
    const MAX_INJECTIONS = isVmActive ? 6 : 18;

    function injectBlock(stmts: Statement[], topLevel = false, inLoop = false): Statement[] {
      const out: Statement[] = [];
      let injectedHere = 0;

      for (const stmt of stmts) {
        let transformed = stmt;
        if (stmt.type === 'FunctionDeclaration') {
          transformed = { ...stmt, body: injectBlock(stmt.body, false, false) };
        } else if (stmt.type === 'DoStatement') {
          transformed = { ...stmt, body: injectBlock(stmt.body, false, inLoop) };
        } else if (stmt.type === 'WhileStatement') {
          transformed = { ...stmt, body: injectBlock(stmt.body, false, true) };
        } else if (stmt.type === 'RepeatStatement') {
          transformed = { ...stmt, body: injectBlock(stmt.body, false, true) };
        } else if (stmt.type === 'IfStatement') {
          transformed = {
            ...stmt,
            clauses: stmt.clauses.map((c) => ({ ...c, body: injectBlock(c.body, false, inLoop) })),
          };
        } else if (stmt.type === 'NumericForStatement') {
          transformed = { ...stmt, body: injectBlock(stmt.body, false, true) };
        } else if (stmt.type === 'GenericForStatement') {
          transformed = { ...stmt, body: injectBlock(stmt.body, false, true) };
        }

        const underBudget =
          !(isVmActive && inLoop) &&
          counter < MAX_INJECTIONS &&
          injectedHere < (topLevel ? 2 : 1);
        const isWrappable =
          transformed.type === 'CallStatement' ||
          transformed.type === 'AssignmentStatement' ||
          transformed.type === 'ReturnStatement';

        if (isWrappable && underBudget) {
          ctx.stats.deadBranchesInserted++;
          injectedHere++;
          out.push(makeOpaqueTrueDiamond(transformed, ++counter));
          continue;
        }

        // Insert decoy branch before runtime statements (never before TypeAlias or after Return/Break/Continue)
        if (
          stmt.type !== 'TypeAliasStatement' &&
          stmt.type !== 'EmptyStatement' &&
          stmt.type !== 'ReturnStatement' &&
          stmt.type !== 'BreakStatement' &&
          stmt.type !== 'ContinueStatement' &&
          underBudget
        ) {
          out.push(makeDecoyBranch(++counter));
          ctx.stats.deadBranchesInserted++;
          injectedHere++;
        }

        out.push(transformed);
      }

      return out;
    }

    const nextBody = injectBlock(ast.body, true);
    return {
      ast: { ...ast, body: nextBody },
      applied: ctx.stats.deadBranchesInserted > before,
      diagnostics: [],
    };
  },
};
