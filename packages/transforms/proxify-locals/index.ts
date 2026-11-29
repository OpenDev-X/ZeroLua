import crypto from 'node:crypto';
import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type { Chunk, Expression, LocalStatement, Statement, TableKeyField } from '../../frontend/shared/ast.ts';

interface ProxySlot {
  tableVar: string;
  slotKey: number;
}

class ProxyScope {
  readonly parent: ProxyScope | null;
  readonly bindings = new Map<string, ProxySlot | null>();

  constructor(parent: ProxyScope | null = null) {
    this.parent = parent;
  }

  declarePlain(name: string): void {
    this.bindings.set(name, null);
  }

  declareProxy(name: string, slot: ProxySlot): void {
    this.bindings.set(name, slot);
  }

  resolve(name: string): ProxySlot | null {
    if (this.bindings.has(name)) {
      return this.bindings.get(name) ?? null;
    }
    return this.parent ? this.parent.resolve(name) : null;
  }
}

const INTERNAL_PROTECTED_NAMES = new Set([
  '__zl_pool',
  '__zl_cache',
  '__zl_dec',
  '__zl_env',
  '_zl_rev',
]);

export const proxifyLocalsPlugin: TransformPlugin = {
  id: 'proxify-locals',
  name: 'Proxify Locals',
  priority: 'P1',
  supportedTargets: ['lua51', 'luau'],
  description: 'Boxes local variable declarations into table-indexed proxy slots to obscure direct register/local tracing.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.proxifyLocals;
  },
  run(ast: Chunk, ctx: TransformContext): TransformPassResult {
    let proxyCounter = 0;
    const before = ctx.stats.proxifiedLocals;
    const isVmActive = ctx.stats.vmVirtualizedChunks > 0;
    const maxProxied = isVmActive ? 28 : 10000;
    let proxiedHere = 0;

    function makeSlot(tableVar: string): ProxySlot {
      return {
        tableVar,
        slotKey: crypto.randomInt(1000, 99999),
      };
    }

    function rewriteExpr(expr: Expression, scope: ProxyScope): Expression {
      switch (expr.type) {
        case 'Identifier': {
          const slot = scope.resolve(expr.name);
          if (!slot) return expr;
          return {
            type: 'IndexExpression',
            base: { type: 'Identifier', name: slot.tableVar },
            index: { type: 'NumericLiteral', value: slot.slotKey, raw: String(slot.slotKey) },
          };
        }
        case 'ParenthesizedExpression':
          return { ...expr, expression: rewriteExpr(expr.expression, scope) };
        case 'UnaryExpression':
          return { ...expr, argument: rewriteExpr(expr.argument, scope) };
        case 'BinaryExpression':
          return {
            ...expr,
            left: rewriteExpr(expr.left, scope),
            right: rewriteExpr(expr.right, scope),
          };
        case 'MemberExpression':
          return { ...expr, base: rewriteExpr(expr.base, scope) };
        case 'IndexExpression':
          return {
            ...expr,
            base: rewriteExpr(expr.base, scope),
            index: rewriteExpr(expr.index, scope),
          };
        case 'CallExpression':
          return {
            ...expr,
            base: rewriteExpr(expr.base, scope),
            arguments: expr.arguments.map((a) => rewriteExpr(a, scope)),
          };
        case 'MethodCallExpression':
          return {
            ...expr,
            base: rewriteExpr(expr.base, scope),
            arguments: expr.arguments.map((a) => rewriteExpr(a, scope)),
          };
        case 'TableConstructorExpression':
          return {
            ...expr,
            fields: expr.fields.map((f) =>
              f.type === 'TableKey'
                ? { ...f, key: rewriteExpr(f.key, scope), value: rewriteExpr(f.value, scope) }
                : { ...f, value: rewriteExpr(f.value, scope) },
            ),
          };
        case 'FunctionExpression': {
          const fnScope = new ProxyScope(scope);
          expr.parameters.forEach((p) => {
            if (p.type === 'Identifier') fnScope.declarePlain(p.name);
          });
          return { ...expr, body: rewriteBlock(expr.body, fnScope) };
        }
        case 'IfExpression':
          return {
            ...expr,
            clauses: expr.clauses.map((c) => ({
              condition: c.condition ? rewriteExpr(c.condition, scope) : undefined,
              value: rewriteExpr(c.value, scope),
            })),
          };
        case 'TypeAssertionExpression':
          return { ...expr, expression: rewriteExpr(expr.expression, scope) };
        case 'InterpolatedStringLiteral':
          return {
            ...expr,
            parts: expr.parts.map((p) =>
              p.kind === 'expr' && p.expression
                ? { ...p, expression: rewriteExpr(p.expression, scope) }
                : p,
            ),
          };
        default:
          return expr;
      }
    }

    function rewriteBlock(stmts: Statement[], parentScope: ProxyScope, inHotLoop = false): Statement[] {
      const scope = new ProxyScope(parentScope);
      const out: Statement[] = [];

      for (const stmt of stmts) {
        switch (stmt.type) {
          case 'LocalStatement': {
            // Skip internal constant pool/cache, hot VM loops, budget overflow, and multi-return init (e.g. `local a, b = foo()`)
            const isInternal = stmt.variables.some((v) => INTERNAL_PROTECTED_NAMES.has(v.name));
            const hasMultiReturnGap =
              stmt.variables.length > 1 && stmt.init.length < stmt.variables.length && stmt.init.length > 0;
            const skipForPerf = (isVmActive && inHotLoop) || proxiedHere >= maxProxied;

            if (isInternal || hasMultiReturnGap || skipForPerf) {
              const nextInit = stmt.init.map((e) => rewriteExpr(e, scope));
              stmt.variables.forEach((v) => scope.declarePlain(v.name));
              out.push({ ...stmt, init: nextInit });
              break;
            }

            const nextInit = stmt.init.map((e) => rewriteExpr(e, scope));
            const tableVar = `__zl_p${++proxyCounter}`;
            const fields: TableKeyField[] = [];

            stmt.variables.forEach((v, idx) => {
              const slot = makeSlot(tableVar);
              scope.declareProxy(v.name, slot);
              ctx.stats.proxifiedLocals++;
              proxiedHere++;
              const initExpr: Expression = nextInit[idx] ?? { type: 'NilLiteral' };
              fields.push({
                type: 'TableKey',
                key: { type: 'NumericLiteral', value: slot.slotKey, raw: String(slot.slotKey) },
                value: initExpr,
              });
            });

            const proxyDecl: LocalStatement = {
              type: 'LocalStatement',
              variables: [{ type: 'Identifier', name: tableVar }],
              init: [
                {
                  type: 'TableConstructorExpression',
                  fields,
                },
              ],
            };
            out.push(proxyDecl);
            break;
          }

          case 'AssignmentStatement':
            out.push({
              ...stmt,
              variables: stmt.variables.map((v) => rewriteExpr(v, scope)),
              init: stmt.init.map((e) => rewriteExpr(e, scope)),
            });
            break;

          case 'CompoundAssignmentStatement':
            out.push({
              ...stmt,
              variable: rewriteExpr(stmt.variable, scope),
              value: rewriteExpr(stmt.value, scope),
            });
            break;

          case 'CallStatement':
            out.push({
              ...stmt,
              expression: rewriteExpr(stmt.expression, scope) as typeof stmt.expression,
            });
            break;

          case 'ReturnStatement':
            out.push({ ...stmt, arguments: stmt.arguments.map((a) => rewriteExpr(a, scope)) });
            break;

          case 'DoStatement':
            out.push({ ...stmt, body: rewriteBlock(stmt.body, scope, inHotLoop) });
            break;

          case 'WhileStatement':
            out.push({
              ...stmt,
              condition: rewriteExpr(stmt.condition, scope),
              body: rewriteBlock(stmt.body, scope, true),
            });
            break;

          case 'RepeatStatement': {
            const repScope = new ProxyScope(scope);
            const body = rewriteBlock(stmt.body, repScope, true);
            const condition = rewriteExpr(stmt.condition, repScope);
            out.push({ ...stmt, body, condition });
            break;
          }

          case 'IfStatement':
            out.push({
              ...stmt,
              clauses: stmt.clauses.map((c) => ({
                ...c,
                condition: c.condition ? rewriteExpr(c.condition, scope) : undefined,
                body: rewriteBlock(c.body, scope, inHotLoop),
              })),
            });
            break;

          case 'NumericForStatement': {
            const start = rewriteExpr(stmt.start, scope);
            const end = rewriteExpr(stmt.end, scope);
            const step = stmt.step ? rewriteExpr(stmt.step, scope) : undefined;
            const loopScope = new ProxyScope(scope);
            loopScope.declarePlain(stmt.variable.name);
            out.push({
              ...stmt,
              start,
              end,
              step,
              body: rewriteBlock(stmt.body, loopScope, true),
            });
            break;
          }

          case 'GenericForStatement': {
            const iterators = stmt.iterators.map((i) => rewriteExpr(i, scope));
            const loopScope = new ProxyScope(scope);
            stmt.variables.forEach((v) => loopScope.declarePlain(v.name));
            out.push({
              ...stmt,
              iterators,
              body: rewriteBlock(stmt.body, loopScope, true),
            });
            break;
          }

          case 'FunctionDeclaration': {
            let nextIdentifier = stmt.identifier;
            if (stmt.isLocal && stmt.identifier?.type === 'Identifier') {
              scope.declarePlain(stmt.identifier.name);
            } else if (stmt.identifier) {
              nextIdentifier = rewriteExpr(stmt.identifier, scope) as typeof stmt.identifier;
            }
            const fnScope = new ProxyScope(scope);
            if (stmt.isMethod) fnScope.declarePlain('self');
            stmt.parameters.forEach((p) => {
              if (p.type === 'Identifier') fnScope.declarePlain(p.name);
            });
            out.push({
              ...stmt,
              identifier: nextIdentifier,
              body: rewriteBlock(stmt.body, fnScope),
            });
            break;
          }

          default:
            out.push(stmt);
            break;
        }
      }

      return out;
    }

    const nextBody = rewriteBlock(ast.body, new ProxyScope(null));
    return {
      ast: { ...ast, body: nextBody },
      applied: ctx.stats.proxifiedLocals > before,
      diagnostics: [],
    };
  },
};
