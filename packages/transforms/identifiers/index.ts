import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type { Chunk, Expression, Identifier, Statement } from '../../frontend/shared/ast.ts';
import { LUA51_KEYWORDS } from '../../frontend/shared/lexer.ts';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_';

function encodeCounter(index: number): string {
  if (index === 0) return 'a';
  let n = index;
  let result = '';
  while (n >= 0) {
    result = ALPHABET[n % 52] + result;
    n = Math.floor(n / 52) - 1;
  }
  return result;
}

class LexicalScope {
  readonly parent: LexicalScope | null;
  readonly bindings = new Map<string, string>();

  constructor(parent: LexicalScope | null = null) {
    this.parent = parent;
  }

  declare(originalName: string, renamedName: string): void {
    this.bindings.set(originalName, renamedName);
  }

  resolve(name: string): string | null {
    if (this.bindings.has(name)) {
      return this.bindings.get(name)!;
    }
    if (this.parent) {
      return this.parent.resolve(name);
    }
    return null;
  }
}

function collectUsedGlobals(ast: Chunk): Set<string> {
  const globals = new Set<string>();

  function visitExpr(expr: Expression, scope: LexicalScope): void {
    switch (expr.type) {
      case 'Identifier':
        if (!scope.resolve(expr.name)) {
          globals.add(expr.name);
        }
        break;
      case 'ParenthesizedExpression':
        visitExpr(expr.expression, scope);
        break;
      case 'UnaryExpression':
        visitExpr(expr.argument, scope);
        break;
      case 'BinaryExpression':
        visitExpr(expr.left, scope);
        visitExpr(expr.right, scope);
        break;
      case 'MemberExpression':
        visitExpr(expr.base, scope);
        break;
      case 'IndexExpression':
        visitExpr(expr.base, scope);
        visitExpr(expr.index, scope);
        break;
      case 'CallExpression':
        visitExpr(expr.base, scope);
        expr.arguments.forEach((a) => visitExpr(a, scope));
        break;
      case 'MethodCallExpression':
        visitExpr(expr.base, scope);
        expr.arguments.forEach((a) => visitExpr(a, scope));
        break;
      case 'TableConstructorExpression':
        expr.fields.forEach((f) => {
          if (f.type === 'TableKey') visitExpr(f.key, scope);
          visitExpr(f.value, scope);
        });
        break;
      case 'FunctionExpression': {
        const fnScope = new LexicalScope(scope);
        for (const p of expr.parameters) {
          if (p.type === 'Identifier') fnScope.declare(p.name, p.name);
        }
        visitBlock(expr.body, fnScope);
        break;
      }
      case 'IfExpression':
        expr.clauses.forEach((c) => {
          if (c.condition) visitExpr(c.condition, scope);
          visitExpr(c.value, scope);
        });
        break;
      case 'TypeAssertionExpression':
        visitExpr(expr.expression, scope);
        break;
      case 'InterpolatedStringLiteral':
        expr.parts.forEach((p) => {
          if (p.expression) visitExpr(p.expression, scope);
        });
        break;
    }
  }

  function visitBlock(stmts: Statement[], parentScope: LexicalScope): void {
    const scope = new LexicalScope(parentScope);
    for (const stmt of stmts) {
      switch (stmt.type) {
        case 'LocalStatement':
          stmt.init.forEach((e) => visitExpr(e, scope));
          stmt.variables.forEach((v) => scope.declare(v.name, v.name));
          break;
        case 'AssignmentStatement':
          stmt.variables.forEach((v) => visitExpr(v, scope));
          stmt.init.forEach((e) => visitExpr(e, scope));
          break;
        case 'CompoundAssignmentStatement':
          visitExpr(stmt.variable, scope);
          visitExpr(stmt.value, scope);
          break;
        case 'CallStatement':
          visitExpr(stmt.expression, scope);
          break;
        case 'ReturnStatement':
          stmt.arguments.forEach((a) => visitExpr(a, scope));
          break;
        case 'DoStatement':
          visitBlock(stmt.body, scope);
          break;
        case 'WhileStatement':
          visitExpr(stmt.condition, scope);
          visitBlock(stmt.body, scope);
          break;
        case 'RepeatStatement':
          visitBlock(stmt.body, scope);
          visitExpr(stmt.condition, scope);
          break;
        case 'IfStatement':
          stmt.clauses.forEach((c) => {
            if (c.condition) visitExpr(c.condition, scope);
            visitBlock(c.body, scope);
          });
          break;
        case 'NumericForStatement': {
          visitExpr(stmt.start, scope);
          visitExpr(stmt.end, scope);
          if (stmt.step) visitExpr(stmt.step, scope);
          const loopScope = new LexicalScope(scope);
          loopScope.declare(stmt.variable.name, stmt.variable.name);
          visitBlock(stmt.body, loopScope);
          break;
        }
        case 'GenericForStatement': {
          stmt.iterators.forEach((i) => visitExpr(i, scope));
          const loopScope = new LexicalScope(scope);
          stmt.variables.forEach((v) => loopScope.declare(v.name, v.name));
          visitBlock(stmt.body, loopScope);
          break;
        }
        case 'FunctionDeclaration': {
          if (stmt.isLocal && stmt.identifier?.type === 'Identifier') {
            scope.declare(stmt.identifier.name, stmt.identifier.name);
          } else if (stmt.identifier && stmt.identifier.type !== 'Identifier') {
            visitExpr(stmt.identifier, scope);
          }
          const fnScope = new LexicalScope(scope);
          if (stmt.isMethod) fnScope.declare('self', 'self');
          for (const p of stmt.parameters) {
            if (p.type === 'Identifier') fnScope.declare(p.name, p.name);
          }
          visitBlock(stmt.body, fnScope);
          break;
        }
      }
    }
  }

  visitBlock(ast.body, new LexicalScope(null));
  return globals;
}

export const identifierRenamingPlugin: TransformPlugin = {
  id: 'identifier-renaming',
  name: 'Safe Identifier Renaming',
  priority: 'P0',
  supportedTargets: ['lua51', 'luau'],
  description:
    'Lexically renames local variables, parameters, and loop binders while preserving globals, table fields, and method names.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.identifierRenaming;
  },
  run(ast: Chunk, ctx: TransformContext): TransformPassResult {
    const reserved = new Set<string>([
      ...LUA51_KEYWORDS,
      'self',
      '_G',
      '_ENV',
      '...',
      ...ctx.config.renaming.reservedNames,
      ...collectUsedGlobals(ast),
    ]);

    let counter = 0;
    const prefix = ctx.config.renaming.prefix || '_z';
    const isMangled = ctx.config.renaming.style === 'mangled';

    function allocateName(): string {
      while (true) {
        let candidate: string;
        if (isMangled) {
          const hex = (counter + 0x10a0 + ((counter * 7919) % 0xfff)).toString(16);
          const glyph = (counter % 2 === 0 ? 'lI' : 'Il') + (counter % 3 === 0 ? '1l' : 'I1');
          candidate = `_${glyph}0x${hex}`;
          counter++;
        } else {
          candidate = `${prefix}${encodeCounter(counter++)}`;
        }
        if (!reserved.has(candidate)) {
          reserved.add(candidate);
          return candidate;
        }
      }
    }

    function renameIdentifierRef(id: Identifier, scope: LexicalScope): Identifier {
      const resolved = scope.resolve(id.name);
      if (resolved) {
        return { ...id, name: resolved };
      }
      return id;
    }

    function transformExpr(expr: Expression, scope: LexicalScope): Expression {
      switch (expr.type) {
        case 'Identifier':
          return renameIdentifierRef(expr, scope);
        case 'ParenthesizedExpression':
          return { ...expr, expression: transformExpr(expr.expression, scope) };
        case 'UnaryExpression':
          return { ...expr, argument: transformExpr(expr.argument, scope) };
        case 'BinaryExpression':
          return {
            ...expr,
            left: transformExpr(expr.left, scope),
            right: transformExpr(expr.right, scope),
          };
        case 'MemberExpression':
          // Preserve property identifier (`expr.identifier`), only rename `expr.base`
          return { ...expr, base: transformExpr(expr.base, scope) };
        case 'IndexExpression':
          return {
            ...expr,
            base: transformExpr(expr.base, scope),
            index: transformExpr(expr.index, scope),
          };
        case 'CallExpression':
          return {
            ...expr,
            base: transformExpr(expr.base, scope),
            arguments: expr.arguments.map((a) => transformExpr(a, scope)),
          };
        case 'MethodCallExpression':
          // Preserve method name (`expr.method`), only rename `expr.base` and args
          return {
            ...expr,
            base: transformExpr(expr.base, scope),
            arguments: expr.arguments.map((a) => transformExpr(a, scope)),
          };
        case 'TableConstructorExpression':
          return {
            ...expr,
            fields: expr.fields.map((f) => {
              if (f.type === 'TableKey') {
                return {
                  ...f,
                  key: transformExpr(f.key, scope),
                  value: transformExpr(f.value, scope),
                };
              }
              // TableKeyString preserves `f.key` field name
              return { ...f, value: transformExpr(f.value, scope) };
            }),
          };
        case 'FunctionExpression': {
          const fnScope = new LexicalScope(scope);
          const nextParams = expr.parameters.map((p) => {
            if (p.type !== 'Identifier') return p;
            if (reserved.has(p.name)) {
              fnScope.declare(p.name, p.name);
              return p;
            }
            const next = allocateName();
            fnScope.declare(p.name, next);
            ctx.stats.renamedIdentifiers++;
            return { ...p, name: next };
          });
          return {
            ...expr,
            parameters: nextParams,
            body: transformBlock(expr.body, fnScope),
          };
        }
        case 'IfExpression':
          return {
            ...expr,
            clauses: expr.clauses.map((c) => ({
              condition: c.condition ? transformExpr(c.condition, scope) : undefined,
              value: transformExpr(c.value, scope),
            })),
          };
        case 'TypeAssertionExpression':
          return { ...expr, expression: transformExpr(expr.expression, scope) };
        case 'InterpolatedStringLiteral':
          return {
            ...expr,
            parts: expr.parts.map((p) =>
              p.kind === 'expr' && p.expression
                ? { ...p, expression: transformExpr(p.expression, scope) }
                : p,
            ),
          };
        default:
          return expr;
      }
    }

    function transformBlock(stmts: Statement[], parentScope: LexicalScope): Statement[] {
      const scope = new LexicalScope(parentScope);
      return stmts.map((stmt) => {
        switch (stmt.type) {
          case 'LocalStatement': {
            // Evaluate initializer in prior scope before binding new locals (Lua scoping rule!)
            const nextInit = stmt.init.map((e) => transformExpr(e, scope));
            const nextVars = stmt.variables.map((v) => {
              if (reserved.has(v.name)) {
                scope.declare(v.name, v.name);
                return v;
              }
              const next = allocateName();
              scope.declare(v.name, next);
              ctx.stats.renamedIdentifiers++;
              return { ...v, name: next };
            });
            return { ...stmt, variables: nextVars, init: nextInit };
          }
          case 'AssignmentStatement':
            return {
              ...stmt,
              variables: stmt.variables.map((v) => transformExpr(v, scope)),
              init: stmt.init.map((e) => transformExpr(e, scope)),
            };
          case 'CompoundAssignmentStatement':
            return {
              ...stmt,
              variable: transformExpr(stmt.variable, scope),
              value: transformExpr(stmt.value, scope),
            };
          case 'CallStatement':
            return {
              ...stmt,
              expression: transformExpr(stmt.expression, scope) as typeof stmt.expression,
            };
          case 'ReturnStatement':
            return {
              ...stmt,
              arguments: stmt.arguments.map((a) => transformExpr(a, scope)),
            };
          case 'DoStatement':
            return { ...stmt, body: transformBlock(stmt.body, scope) };
          case 'WhileStatement':
            return {
              ...stmt,
              condition: transformExpr(stmt.condition, scope),
              body: transformBlock(stmt.body, scope),
            };
          case 'RepeatStatement':
            // In Lua, `until` condition can reference locals declared inside repeat body
            {
              const repScope = new LexicalScope(scope);
              const nextBody = transformBlock(stmt.body, repScope);
              const nextCond = transformExpr(stmt.condition, repScope);
              return { ...stmt, body: nextBody, condition: nextCond };
            }
          case 'IfStatement':
            return {
              ...stmt,
              clauses: stmt.clauses.map((c) => ({
                ...c,
                condition: c.condition ? transformExpr(c.condition, scope) : undefined,
                body: transformBlock(c.body, scope),
              })),
            };
          case 'NumericForStatement': {
            const start = transformExpr(stmt.start, scope);
            const end = transformExpr(stmt.end, scope);
            const step = stmt.step ? transformExpr(stmt.step, scope) : undefined;
            const loopScope = new LexicalScope(scope);
            let nextVar = stmt.variable;
            if (!reserved.has(stmt.variable.name)) {
              const next = allocateName();
              loopScope.declare(stmt.variable.name, next);
              ctx.stats.renamedIdentifiers++;
              nextVar = { ...stmt.variable, name: next };
            } else {
              loopScope.declare(stmt.variable.name, stmt.variable.name);
            }
            return {
              ...stmt,
              variable: nextVar,
              start,
              end,
              step,
              body: transformBlock(stmt.body, loopScope),
            };
          }
          case 'GenericForStatement': {
            const iterators = stmt.iterators.map((i) => transformExpr(i, scope));
            const loopScope = new LexicalScope(scope);
            const nextVars = stmt.variables.map((v) => {
              if (reserved.has(v.name)) {
                loopScope.declare(v.name, v.name);
                return v;
              }
              const next = allocateName();
              loopScope.declare(v.name, next);
              ctx.stats.renamedIdentifiers++;
              return { ...v, name: next };
            });
            return {
              ...stmt,
              variables: nextVars,
              iterators,
              body: transformBlock(stmt.body, loopScope),
            };
          }
          case 'FunctionDeclaration': {
            let nextIdentifier = stmt.identifier;
            if (stmt.isLocal && stmt.identifier?.type === 'Identifier') {
              if (!reserved.has(stmt.identifier.name)) {
                const next = allocateName();
                scope.declare(stmt.identifier.name, next);
                ctx.stats.renamedIdentifiers++;
                nextIdentifier = { ...stmt.identifier, name: next };
              } else {
                scope.declare(stmt.identifier.name, stmt.identifier.name);
              }
            } else if (stmt.identifier) {
              // For global/member function `function M:foo()`, only rename base if it's a local table `M`
              nextIdentifier = transformExpr(stmt.identifier, scope) as typeof stmt.identifier;
            }

            const fnScope = new LexicalScope(scope);
            if (stmt.isMethod) fnScope.declare('self', 'self');
            const nextParams = stmt.parameters.map((p) => {
              if (p.type !== 'Identifier') return p;
              if (reserved.has(p.name)) {
                fnScope.declare(p.name, p.name);
                return p;
              }
              const next = allocateName();
              fnScope.declare(p.name, next);
              ctx.stats.renamedIdentifiers++;
              return { ...p, name: next };
            });

            return {
              ...stmt,
              identifier: nextIdentifier,
              parameters: nextParams,
              body: transformBlock(stmt.body, fnScope),
            };
          }
          default:
            return stmt;
        }
      });
    }

    const before = ctx.stats.renamedIdentifiers;
    const nextAst: Chunk = {
      ...ast,
      body: transformBlock(ast.body, new LexicalScope(null)),
    };
    return {
      ast: nextAst,
      applied: ctx.stats.renamedIdentifiers > before,
      diagnostics: [],
    };
  },
};
