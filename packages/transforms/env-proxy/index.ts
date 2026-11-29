import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type {
  AssignmentStatement,
  Chunk,
  Expression,
  FunctionExpression,
  IndexExpression,
  LocalStatement,
  Statement,
  StringLiteral,
} from '../../frontend/shared/ast.ts';
import { parseSource } from '../../frontend/index.ts';

class EnvLexicalScope {
  readonly parent: EnvLexicalScope | null;
  readonly locals = new Set<string>();

  constructor(parent: EnvLexicalScope | null = null) {
    this.parent = parent;
  }

  declare(name: string): void {
    this.locals.add(name);
  }

  isLocal(name: string): boolean {
    if (this.locals.has(name)) return true;
    return this.parent ? this.parent.isLocal(name) : false;
  }
}

const PROTECTED_GLOBALS = new Set([
  '_G',
  '_ENV',
  'getfenv',
  'setfenv',
  'self',
  '__zl_env',
  '__zl_pool',
  '__zl_cache',
  '__zl_dec',
]);

function strLit(name: string): StringLiteral {
  return {
    type: 'StringLiteral',
    value: name,
    raw: JSON.stringify(name),
    quoteStyle: 'double',
  };
}

export const envProxyPlugin: TransformPlugin = {
  id: 'env-proxy',
  name: 'Environment & Member Proxy Shield',
  priority: 'P1',
  supportedTargets: ['lua51', 'luau'],
  description:
    'Routes global references and dot-member property accesses through an environment index lookup so API names enter the encrypted string pool.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.envProxy;
  },
  run(ast: Chunk, ctx: TransformContext): TransformPassResult {
    const envVar = '__zl_env';
    const before = ctx.stats.proxifiedGlobals;

    function rewriteExpr(expr: Expression, scope: EnvLexicalScope): Expression {
      switch (expr.type) {
        case 'Identifier': {
          if (scope.isLocal(expr.name) || PROTECTED_GLOBALS.has(expr.name)) {
            return expr;
          }
          ctx.stats.proxifiedGlobals++;
          return {
            type: 'IndexExpression',
            base: { type: 'Identifier', name: envVar },
            index: strLit(expr.name),
          } satisfies IndexExpression;
        }

        case 'MemberExpression': {
          const nextBase = rewriteExpr(expr.base, scope);
          if (expr.indexer === '.') {
            ctx.stats.proxifiedGlobals++;
            return {
              type: 'IndexExpression',
              base: nextBase,
              index: strLit(expr.identifier.name),
            } satisfies IndexExpression;
          }
          return { ...expr, base: nextBase };
        }

        case 'IndexExpression':
          return {
            ...expr,
            base: rewriteExpr(expr.base, scope),
            index: rewriteExpr(expr.index, scope),
          };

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
          const fnScope = new EnvLexicalScope(scope);
          expr.parameters.forEach((p) => {
            if (p.type === 'Identifier') fnScope.declare(p.name);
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

    function rewriteBlock(stmts: Statement[], parentScope: EnvLexicalScope): Statement[] {
      const scope = new EnvLexicalScope(parentScope);

      return stmts.map((stmt) => {
        switch (stmt.type) {
          case 'LocalStatement': {
            const nextInit = stmt.init.map((e) => rewriteExpr(e, scope));
            stmt.variables.forEach((v) => scope.declare(v.name));
            return { ...stmt, init: nextInit };
          }

          case 'AssignmentStatement':
            return {
              ...stmt,
              variables: stmt.variables.map((v) => rewriteExpr(v, scope)),
              init: stmt.init.map((e) => rewriteExpr(e, scope)),
            };

          case 'CompoundAssignmentStatement':
            return {
              ...stmt,
              variable: rewriteExpr(stmt.variable, scope),
              value: rewriteExpr(stmt.value, scope),
            };

          case 'CallStatement':
            return {
              ...stmt,
              expression: rewriteExpr(stmt.expression, scope) as typeof stmt.expression,
            };

          case 'ReturnStatement':
            return { ...stmt, arguments: stmt.arguments.map((a) => rewriteExpr(a, scope)) };

          case 'DoStatement':
            return { ...stmt, body: rewriteBlock(stmt.body, scope) };

          case 'WhileStatement':
            return {
              ...stmt,
              condition: rewriteExpr(stmt.condition, scope),
              body: rewriteBlock(stmt.body, scope),
            };

          case 'RepeatStatement': {
            const repScope = new EnvLexicalScope(scope);
            const body = rewriteBlock(stmt.body, repScope);
            const condition = rewriteExpr(stmt.condition, repScope);
            return { ...stmt, body, condition };
          }

          case 'IfStatement':
            return {
              ...stmt,
              clauses: stmt.clauses.map((c) => ({
                ...c,
                condition: c.condition ? rewriteExpr(c.condition, scope) : undefined,
                body: rewriteBlock(c.body, scope),
              })),
            };

          case 'NumericForStatement': {
            const start = rewriteExpr(stmt.start, scope);
            const end = rewriteExpr(stmt.end, scope);
            const step = stmt.step ? rewriteExpr(stmt.step, scope) : undefined;
            const loopScope = new EnvLexicalScope(scope);
            loopScope.declare(stmt.variable.name);
            return {
              ...stmt,
              start,
              end,
              step,
              body: rewriteBlock(stmt.body, loopScope),
            };
          }

          case 'GenericForStatement': {
            const iterators = stmt.iterators.map((i) => rewriteExpr(i, scope));
            const loopScope = new EnvLexicalScope(scope);
            stmt.variables.forEach((v) => loopScope.declare(v.name));
            return {
              ...stmt,
              iterators,
              body: rewriteBlock(stmt.body, loopScope),
            };
          }

          case 'FunctionDeclaration': {
            if (stmt.isLocal && stmt.identifier?.type === 'Identifier') {
              scope.declare(stmt.identifier.name);
              const fnScope = new EnvLexicalScope(scope);
              stmt.parameters.forEach((p) => {
                if (p.type === 'Identifier') fnScope.declare(p.name);
              });
              return { ...stmt, body: rewriteBlock(stmt.body, fnScope) };
            }

            // Global or table-dot function `function Foo(...)` -> `_zl_env["Foo"] = function(...)`
            const fnScope = new EnvLexicalScope(scope);
            if (stmt.isMethod) fnScope.declare('self');
            stmt.parameters.forEach((p) => {
              if (p.type === 'Identifier') fnScope.declare(p.name);
            });
            const nextBody = rewriteBlock(stmt.body, fnScope);

            if (!stmt.isLocal && stmt.identifier) {
              if (stmt.isMethod && stmt.identifier.type === 'MemberExpression') {
                const targetExpr: IndexExpression = {
                  type: 'IndexExpression',
                  base: rewriteExpr(stmt.identifier.base, scope),
                  index: strLit(stmt.identifier.identifier.name),
                };
                ctx.stats.proxifiedGlobals++;
                const fnExpr: FunctionExpression = {
                  type: 'FunctionExpression',
                  generics: stmt.generics,
                  attributes: stmt.attributes,
                  parameters: [{ type: 'Identifier', name: 'self' }, ...stmt.parameters],
                  returnType: stmt.returnType,
                  body: nextBody,
                };
                return {
                  type: 'AssignmentStatement',
                  variables: [targetExpr],
                  init: [fnExpr],
                } satisfies AssignmentStatement;
              }
              if (!stmt.isMethod) {
                const targetExpr = rewriteExpr(stmt.identifier, scope);
                const fnExpr: FunctionExpression = {
                  type: 'FunctionExpression',
                  generics: stmt.generics,
                  attributes: stmt.attributes,
                  parameters: stmt.parameters,
                  returnType: stmt.returnType,
                  body: nextBody,
                };
                return {
                  type: 'AssignmentStatement',
                  variables: [targetExpr],
                  init: [fnExpr],
                } satisfies AssignmentStatement;
              }
            }

            return {
              ...stmt,
              identifier: stmt.identifier
                ? (rewriteExpr(stmt.identifier, scope) as typeof stmt.identifier)
                : null,
              body: nextBody,
            };
          }

          default:
            return stmt;
        }
      });
    }

    const rewrittenBody = rewriteBlock(ast.body, new EnvLexicalScope(null));
    if (ctx.stats.proxifiedGlobals === before) {
      return { ast, applied: false, diagnostics: [] };
    }

    const envInitSrc = `local ${envVar} = (type(getfenv) == "function" and getfenv(0)) or _G`;
    const envParsed = parseSource(envInitSrc, ctx.target);
    const typeAliases = rewrittenBody.filter((s) => s.type === 'TypeAliasStatement');
    const runtimeBody = rewrittenBody.filter((s) => s.type !== 'TypeAliasStatement');

    return {
      ast: {
        ...ast,
        body: [
          ...typeAliases,
          ...(envParsed.ast.body as LocalStatement[]),
          ...runtimeBody,
        ],
      },
      applied: true,
      diagnostics: [],
    };
  },
};
