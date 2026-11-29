import crypto from 'node:crypto';
import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type {
  AssignmentStatement,
  Chunk,
  Expression,
  FunctionExpression,
  IfStatement,
  LocalStatement,
  Statement,
  WhileStatement,
} from '../../frontend/shared/ast.ts';

function containsDirectLoopJump(stmts: Statement[]): boolean {
  for (const s of stmts) {
    if (s.type === 'BreakStatement' || s.type === 'ContinueStatement') return true;
    if (s.type === 'DoStatement' && containsDirectLoopJump(s.body)) return true;
    if (s.type === 'IfStatement') {
      if (s.clauses.some((c) => containsDirectLoopJump(c.body))) return true;
    }
    // Inner loops capture their own break/continue, so we don't recurse into While/Repeat/For
  }
  return false;
}

function makeUniqueIds(count: number): number[] {
  const used = new Set<number>();
  const out: number[] = [];
  while (out.length < count) {
    const id = crypto.randomInt(1000, 99999);
    if (!used.has(id)) {
      used.add(id);
      out.push(id);
    }
  }
  return out;
}

function makeOpaquePredicateTrue(): Expression {
  const k = crypto.randomInt(5, 35);
  const sq = k * k;
  // ((k * k) - sq) == 0  -> always true, algebraic identity
  return {
    type: 'BinaryExpression',
    operator: '==',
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
            left: { type: 'NumericLiteral', value: k, raw: String(k) },
            right: { type: 'NumericLiteral', value: k, raw: String(k) },
          },
        },
        right: { type: 'NumericLiteral', value: sq, raw: String(sq) },
      },
    },
    right: { type: 'NumericLiteral', value: 0, raw: '0' },
  };
}

function buildStateBstDispatch(
  entries: Array<{ stateId: number; body: Statement[] }>,
  stateVar: string,
): IfStatement {
  if (entries.length === 1) {
    return {
      type: 'IfStatement',
      clauses: [
        {
          type: 'IfClause',
          condition: {
            type: 'BinaryExpression',
            operator: '==',
            left: { type: 'Identifier', name: stateVar },
            right: { type: 'NumericLiteral', value: entries[0].stateId, raw: String(entries[0].stateId) },
          },
          body: entries[0].body,
        },
      ],
    };
  }
  if (entries.length === 2) {
    return {
      type: 'IfStatement',
      clauses: [
        {
          type: 'IfClause',
          condition: {
            type: 'BinaryExpression',
            operator: '==',
            left: { type: 'Identifier', name: stateVar },
            right: { type: 'NumericLiteral', value: entries[0].stateId, raw: String(entries[0].stateId) },
          },
          body: entries[0].body,
        },
        {
          type: 'ElseifClause',
          condition: {
            type: 'BinaryExpression',
            operator: '==',
            left: { type: 'Identifier', name: stateVar },
            right: { type: 'NumericLiteral', value: entries[1].stateId, raw: String(entries[1].stateId) },
          },
          body: entries[1].body,
        },
      ],
    };
  }

  const mid = Math.floor(entries.length / 2);
  const pivot = entries[mid].stateId;
  const leftIf = buildStateBstDispatch(entries.slice(0, mid), stateVar);
  const rightIf = buildStateBstDispatch(entries.slice(mid), stateVar);

  return {
    type: 'IfStatement',
    clauses: [
      {
        type: 'IfClause',
        condition: {
          type: 'BinaryExpression',
          operator: '<',
          left: { type: 'Identifier', name: stateVar },
          right: { type: 'NumericLiteral', value: pivot, raw: String(pivot) },
        },
        body: [leftIf],
      },
      {
        type: 'ElseClause',
        body: [rightIf],
      },
    ],
  };
}

function makeDeltaJump(stateVar: string, currentId: number, nextId: number, mod: number): AssignmentStatement {
  // Modular jump update: state = (state + delta) % mod -> hides literal nextId from static analyzers
  const delta = (nextId - currentId + mod) % mod;
  return {
    type: 'AssignmentStatement',
    variables: [{ type: 'Identifier', name: stateVar }],
    init: [
      {
        type: 'BinaryExpression',
        operator: '%',
        left: {
          type: 'ParenthesizedExpression',
          expression: {
            type: 'BinaryExpression',
            operator: '+',
            left: { type: 'Identifier', name: stateVar },
            right: { type: 'NumericLiteral', value: delta, raw: String(delta) },
          },
        },
        right: { type: 'NumericLiteral', value: mod, raw: String(mod) },
      },
    ],
  };
}

export const controlFlowPlugin: TransformPlugin = {
  id: 'control-flow',
  name: 'Control-Flow Flattening (Jump State Machine)',
  priority: 'P1',
  supportedTargets: ['lua51', 'luau'],
  description:
    'Flattens sequential blocks into a BST jump-based state machine with modular state transitions, hoisted locals, decoy states, and opaque predicates.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.controlFlowFlattening;
  },
  run(ast: Chunk, ctx: TransformContext): TransformPassResult {
    let stateVarCounter = 0;
    const isVmActive = ctx.stats.vmVirtualizedChunks > 0;
    const before = ctx.stats.flattenedBlocks;
    const STATE_MOD = 100003;
    const MAX_INNER_FLATTENED = isVmActive ? 3 : 18;
    let passFlattened = 0;

    function isDeadCodeDecoyBlock(stmts: Statement[]): boolean {
      return stmts.every(
        (s) =>
          s.type === 'LocalStatement' &&
          s.variables.some((v) => v.name.startsWith('__zl_junk_')),
      );
    }

    function flattenSequence(stmts: Statement[], isInnerControlBlock = false): Statement[] {
      if (isInnerControlBlock && passFlattened >= MAX_INNER_FLATTENED) {
        return stmts;
      }
      const typeAliases = stmts.filter((s) => s.type === 'TypeAliasStatement');
      const runtime = stmts.filter((s) => s.type !== 'TypeAliasStatement' && s.type !== 'EmptyStatement');

      if (runtime.length < 2 || isDeadCodeDecoyBlock(runtime) || containsDirectLoopJump(runtime)) {
        return stmts;
      }

      const hoistedLocals: LocalStatement[] = [];
      const dispatched: Statement[] = [];

      for (const s of runtime) {
        if (s.type === 'LocalStatement') {
          const plainVars = s.variables.map((v) => ({
            ...v,
            typeAnnotation: undefined,
          }));
          hoistedLocals.push({
            type: 'LocalStatement',
            variables: plainVars,
            init: [],
          });
          if (s.init.length > 0) {
            dispatched.push({
              type: 'AssignmentStatement',
              variables: s.variables.map((v) => ({ type: 'Identifier', name: v.name })),
              init: s.init,
            } satisfies AssignmentStatement);
          }
        } else if (s.type === 'FunctionDeclaration' && s.isLocal && s.identifier?.type === 'Identifier') {
          hoistedLocals.push({
            type: 'LocalStatement',
            variables: [{ type: 'Identifier', name: s.identifier.name }],
            init: [],
          });
          const fnExpr: FunctionExpression = {
            type: 'FunctionExpression',
            generics: s.generics,
            attributes: s.attributes,
            parameters: s.parameters,
            returnType: s.returnType,
            body: s.body,
          };
          dispatched.push({
            type: 'AssignmentStatement',
            variables: [{ type: 'Identifier', name: s.identifier.name }],
            init: [fnExpr],
          });
        } else {
          dispatched.push(s);
        }
      }

      const minLen = isVmActive && isInnerControlBlock ? 4 : 2;
      if (dispatched.length < minLen) {
        return stmts;
      }

      passFlattened++;
      ctx.stats.flattenedBlocks++;
      const stateVar = `__zl_st${++stateVarCounter}`;
      const decoyCount = 2;
      const stateIds = makeUniqueIds(dispatched.length + 1 + decoyCount);
      const exitState = stateIds[dispatched.length];
      const decoyIds = stateIds.slice(dispatched.length + 1);

      const branches = dispatched.map((stmt, idx) => {
        const currentId = stateIds[idx];
        const nextId = stateIds[idx + 1];
        const body: Statement[] =
          stmt.type === 'ReturnStatement'
            ? [stmt]
            : [stmt, makeDeltaJump(stateVar, currentId, nextId, STATE_MOD)];
        return { stateId: currentId, body };
      });

      decoyIds.forEach((dId, dIdx) => {
        const fakeNext = stateIds[crypto.randomInt(0, dispatched.length + 1)];
        const dummyVar = `__zl_df${stateVarCounter}_${dIdx}`;
        const dummyVal = crypto.randomInt(11, 99);
        branches.push({
          stateId: dId,
          body: [
            {
              type: 'LocalStatement',
              variables: [{ type: 'Identifier', name: dummyVar }],
              init: [{ type: 'NumericLiteral', value: dummyVal, raw: String(dummyVal) }],
            },
            makeDeltaJump(stateVar, dId, fakeNext, STATE_MOD),
          ],
        });
      });

      // Sort by numeric stateId to emit an O(log N) Binary Search Tree jump dispatcher
      branches.sort((a, b) => a.stateId - b.stateId);
      const dispatchIf = buildStateBstDispatch(branches, stateVar);

      const stateInit: LocalStatement = {
        type: 'LocalStatement',
        variables: [{ type: 'Identifier', name: stateVar }],
        init: [{ type: 'NumericLiteral', value: stateIds[0], raw: String(stateIds[0]) }],
      };

      const loopStmt: WhileStatement = {
        type: 'WhileStatement',
        condition: {
          type: 'BinaryExpression',
          operator: 'and',
          left: {
            type: 'BinaryExpression',
            operator: '~=',
            left: { type: 'Identifier', name: stateVar },
            right: { type: 'NumericLiteral', value: exitState, raw: String(exitState) },
          },
          right: makeOpaquePredicateTrue(),
        },
        body: [dispatchIf],
      };

      return [...typeAliases, ...hoistedLocals, stateInit, loopStmt];
    }

    function visitExpr(expr: Expression): Expression {
      if (expr.type === 'FunctionExpression') {
        return { ...expr, body: flattenSequence(visitNested(expr.body)) };
      }
      if (expr.type === 'CallExpression') {
        return { ...expr, base: visitExpr(expr.base), arguments: expr.arguments.map(visitExpr) };
      }
      if (expr.type === 'MethodCallExpression') {
        return { ...expr, base: visitExpr(expr.base), arguments: expr.arguments.map(visitExpr) };
      }
      if (expr.type === 'TableConstructorExpression') {
        return {
          ...expr,
          fields: expr.fields.map((f) =>
            f.type === 'TableKey'
              ? { ...f, key: visitExpr(f.key), value: visitExpr(f.value) }
              : { ...f, value: visitExpr(f.value) },
          ),
        };
      }
      if (expr.type === 'BinaryExpression') {
        return { ...expr, left: visitExpr(expr.left), right: visitExpr(expr.right) };
      }
      if (expr.type === 'UnaryExpression') {
        return { ...expr, argument: visitExpr(expr.argument) };
      }
      if (expr.type === 'ParenthesizedExpression') {
        return { ...expr, expression: visitExpr(expr.expression) };
      }
      if (expr.type === 'IndexExpression') {
        return { ...expr, base: visitExpr(expr.base), index: visitExpr(expr.index) };
      }
      if (expr.type === 'MemberExpression') {
        return { ...expr, base: visitExpr(expr.base) };
      }
      if (expr.type === 'IfExpression') {
        return {
          ...expr,
          clauses: expr.clauses.map((c) => ({
            condition: c.condition ? visitExpr(c.condition) : undefined,
            value: visitExpr(c.value),
          })),
        };
      }
      if (expr.type === 'TypeAssertionExpression') {
        return { ...expr, expression: visitExpr(expr.expression) };
      }
      if (expr.type === 'InterpolatedStringLiteral') {
        return {
          ...expr,
          parts: expr.parts.map((p) =>
            p.kind === 'expr' && p.expression ? { ...p, expression: visitExpr(p.expression) } : p,
          ),
        };
      }
      return expr;
    }

    function visitNested(stmts: Statement[]): Statement[] {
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
            return { ...stmt, body: flattenSequence(visitNested(stmt.body), true) };
          case 'WhileStatement':
            return { ...stmt, condition: visitExpr(stmt.condition), body: flattenSequence(visitNested(stmt.body), true) };
          case 'RepeatStatement':
            return { ...stmt, body: flattenSequence(visitNested(stmt.body), true), condition: visitExpr(stmt.condition) };
          case 'IfStatement':
            return {
              ...stmt,
              clauses: stmt.clauses.map((c) => ({
                ...c,
                condition: c.condition ? visitExpr(c.condition) : undefined,
                body: flattenSequence(visitNested(c.body), true),
              })),
            };
          case 'NumericForStatement':
            return {
              ...stmt,
              start: visitExpr(stmt.start),
              end: visitExpr(stmt.end),
              step: stmt.step ? visitExpr(stmt.step) : undefined,
              body: flattenSequence(visitNested(stmt.body), true),
            };
          case 'GenericForStatement':
            return {
              ...stmt,
              iterators: stmt.iterators.map(visitExpr),
              body: flattenSequence(visitNested(stmt.body), true),
            };
          case 'FunctionDeclaration':
            return { ...stmt, body: flattenSequence(visitNested(stmt.body)) };
          default:
            return stmt;
        }
      });
    }

    const nestedProcessed = visitNested(ast.body);
    const flattenedChunk = flattenSequence(nestedProcessed);

    return {
      ast: { ...ast, body: flattenedChunk },
      applied: ctx.stats.flattenedBlocks > before,
      diagnostics: [],
    };
  },
};
