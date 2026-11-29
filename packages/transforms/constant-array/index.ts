import crypto from 'node:crypto';
import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type {
  CallExpression,
  Chunk,
  Expression,
  FunctionDeclaration,
  LocalStatement,
  Statement,
  StringLiteral,
} from '../../frontend/shared/ast.ts';
import { parseSource } from '../../frontend/index.ts';

function encodeRawByteString(
  input: string,
  isByteEncoded: boolean,
  key: number,
  step: number,
  lcgMult: number,
  lcgInc: number,
): StringLiteral {
  const bytes = isByteEncoded
    ? Buffer.from(Array.from(input, (ch) => ch.charCodeAt(0) & 0xff))
    : Buffer.from(input, 'utf8');
  const iv1 = crypto.randomInt(1, 255);
  const iv2 = crypto.randomInt(1, 255);
  let st = (iv1 * 257 + iv2 + key) % 65536;
  let prev = (iv1 + iv2) % 256;
  let rawChars = String.fromCharCode(iv1, iv2);
  for (let i = 0; i < bytes.length; i++) {
    st = (st * lcgMult + lcgInc) % 65536;
    const pos = i + 1; // 1-based decoded char position
    const shifted = (bytes[i] + (st % 256) + pos * step + prev) % 256;
    prev = shifted;
    rawChars += String.fromCharCode(shifted);
  }
  return {
    type: 'StringLiteral',
    value: rawChars,
    raw: JSON.stringify(rawChars),
    quoteStyle: 'double',
    isByteEncoded: true,
  };
}

export const constantArrayPlugin: TransformPlugin = {
  id: 'constant-array',
  name: 'Encrypted Constant Array Pool',
  priority: 'P1',
  supportedTargets: ['lua51', 'luau'],
  description:
    'Extracts string literals into a shuffled, rotating-cipher constant pool with a memoized pure-Lua decoder.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.constantArray;
  },
  run(ast: Chunk, ctx: TransformContext): TransformPassResult {
    const uniqueStrings = new Map<string, number>();
    const rawValues: Array<{ value: string; isByteEncoded: boolean }> = [];

    function registerString(val: string, isByteEncoded: boolean): number {
      const mapKey = `${isByteEncoded ? 'B' : 'U'}:${val}`;
      const existing = uniqueStrings.get(mapKey);
      if (existing !== undefined) return existing;
      const idx = rawValues.length;
      uniqueStrings.set(mapKey, idx);
      rawValues.push({ value: val, isByteEncoded });
      return idx;
    }

    function collectExpr(expr: Expression): void {
      switch (expr.type) {
        case 'StringLiteral':
          if (!expr.skipConstantPool) {
            registerString(expr.value, expr.isByteEncoded === true);
          }
          break;
        case 'ParenthesizedExpression':
          collectExpr(expr.expression);
          break;
        case 'UnaryExpression':
          collectExpr(expr.argument);
          break;
        case 'BinaryExpression':
          collectExpr(expr.left);
          collectExpr(expr.right);
          break;
        case 'MemberExpression':
          collectExpr(expr.base);
          break;
        case 'IndexExpression':
          collectExpr(expr.base);
          collectExpr(expr.index);
          break;
        case 'CallExpression':
          collectExpr(expr.base);
          expr.arguments.forEach(collectExpr);
          break;
        case 'MethodCallExpression':
          collectExpr(expr.base);
          expr.arguments.forEach(collectExpr);
          break;
        case 'TableConstructorExpression':
          expr.fields.forEach((f) => {
            if (f.type === 'TableKey') collectExpr(f.key);
            collectExpr(f.value);
          });
          break;
        case 'FunctionExpression':
          collectBlock(expr.body);
          break;
        case 'IfExpression':
          expr.clauses.forEach((c) => {
            if (c.condition) collectExpr(c.condition);
            collectExpr(c.value);
          });
          break;
        case 'TypeAssertionExpression':
          collectExpr(expr.expression);
          break;
        case 'InterpolatedStringLiteral':
          expr.parts.forEach((p) => {
            if (p.expression) collectExpr(p.expression);
          });
          break;
      }
    }

    function collectBlock(stmts: Statement[]): void {
      for (const stmt of stmts) {
        switch (stmt.type) {
          case 'LocalStatement':
            stmt.init.forEach(collectExpr);
            break;
          case 'AssignmentStatement':
            stmt.variables.forEach(collectExpr);
            stmt.init.forEach(collectExpr);
            break;
          case 'CompoundAssignmentStatement':
            collectExpr(stmt.variable);
            collectExpr(stmt.value);
            break;
          case 'CallStatement':
            collectExpr(stmt.expression);
            break;
          case 'ReturnStatement':
            stmt.arguments.forEach(collectExpr);
            break;
          case 'DoStatement':
            collectBlock(stmt.body);
            break;
          case 'WhileStatement':
            collectExpr(stmt.condition);
            collectBlock(stmt.body);
            break;
          case 'RepeatStatement':
            collectBlock(stmt.body);
            collectExpr(stmt.condition);
            break;
          case 'IfStatement':
            stmt.clauses.forEach((c) => {
              if (c.condition) collectExpr(c.condition);
              collectBlock(c.body);
            });
            break;
          case 'NumericForStatement':
            collectExpr(stmt.start);
            collectExpr(stmt.end);
            if (stmt.step) collectExpr(stmt.step);
            collectBlock(stmt.body);
            break;
          case 'GenericForStatement':
            stmt.iterators.forEach(collectExpr);
            collectBlock(stmt.body);
            break;
          case 'FunctionDeclaration':
            collectBlock(stmt.body);
            break;
        }
      }
    }

    collectBlock(ast.body);
    if (rawValues.length === 0) {
      return { ast, applied: false, diagnostics: [] };
    }

    // Shuffle real indices and interleave encrypted decoy entries into the constant pool
    const decoyCount = 3;
    type PoolSlotItem = { origIdx: number | null; value: string; isByteEncoded: boolean };
    const combined: PoolSlotItem[] = rawValues.map((entry, idx) => ({
      origIdx: idx,
      value: entry.value,
      isByteEncoded: entry.isByteEncoded,
    }));
    for (let d = 0; d < decoyCount; d++) {
      const len = crypto.randomInt(6, 18);
      let fake = '';
      for (let k = 0; k < len; k++) {
        fake += String.fromCharCode(crypto.randomInt(33, 126));
      }
      combined.push({ origIdx: null, value: fake, isByteEncoded: true });
    }
    for (let i = combined.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      [combined[i], combined[j]] = [combined[j], combined[i]];
    }
    const indexToPoolSlot = new Map<number, number>();
    const shuffledValues: Array<{ value: string; isByteEncoded: boolean }> = [];
    combined.forEach((item, slot) => {
      if (item.origIdx !== null) {
        indexToPoolSlot.set(item.origIdx, slot + 1); // 1-based Lua table index
      }
      shuffledValues.push({ value: item.value, isByteEncoded: item.isByteEncoded });
    });

    const cipherKey = crypto.randomInt(107, 1997);
    const cipherStep = crypto.randomInt(3, 29);
    const lcgMult = crypto.randomInt(13, 97) * 4 + 1;
    const lcgInc = crypto.randomInt(17, 999) * 2 + 1;
    const indexBias = crypto.randomInt(100, 999);
    const rot = shuffledValues.length >= 2 ? crypto.randomInt(1, shuffledValues.length) : 0;
    const emittedValues =
      rot > 0
        ? [
            ...shuffledValues.slice(shuffledValues.length - rot),
            ...shuffledValues.slice(0, shuffledValues.length - rot),
          ]
        : shuffledValues;

    const poolVar = '__zl_pool';
    const cacheVar = '__zl_cache';
    const decodeFn = '__zl_dec';

    function makeLookupCall(value: string, isByteEncoded: boolean): CallExpression {
      const mapKey = `${isByteEncoded ? 'B' : 'U'}:${value}`;
      const origIdx = uniqueStrings.get(mapKey)!;
      const luaIdx = indexToPoolSlot.get(origIdx)! + indexBias;
      return {
        type: 'CallExpression',
        base: { type: 'Identifier', name: decodeFn },
        arguments: [{ type: 'NumericLiteral', value: luaIdx, raw: String(luaIdx) }],
      };
    }

    function rewriteExpr(expr: Expression): Expression {
      switch (expr.type) {
        case 'StringLiteral':
          if (expr.skipConstantPool) {
            return expr;
          }
          return makeLookupCall(expr.value, expr.isByteEncoded === true);
        case 'ParenthesizedExpression':
          return { ...expr, expression: rewriteExpr(expr.expression) };
        case 'UnaryExpression':
          return { ...expr, argument: rewriteExpr(expr.argument) };
        case 'BinaryExpression':
          return { ...expr, left: rewriteExpr(expr.left), right: rewriteExpr(expr.right) };
        case 'MemberExpression':
          return { ...expr, base: rewriteExpr(expr.base) };
        case 'IndexExpression':
          return { ...expr, base: rewriteExpr(expr.base), index: rewriteExpr(expr.index) };
        case 'CallExpression':
          return {
            ...expr,
            base: rewriteExpr(expr.base),
            arguments: expr.arguments.map(rewriteExpr),
          };
        case 'MethodCallExpression':
          return {
            ...expr,
            base: rewriteExpr(expr.base),
            arguments: expr.arguments.map(rewriteExpr),
          };
        case 'TableConstructorExpression':
          return {
            ...expr,
            fields: expr.fields.map((f) =>
              f.type === 'TableKey'
                ? { ...f, key: rewriteExpr(f.key), value: rewriteExpr(f.value) }
                : { ...f, value: rewriteExpr(f.value) },
            ),
          };
        case 'FunctionExpression':
          return { ...expr, body: rewriteBlock(expr.body) };
        case 'IfExpression':
          return {
            ...expr,
            clauses: expr.clauses.map((c) => ({
              condition: c.condition ? rewriteExpr(c.condition) : undefined,
              value: rewriteExpr(c.value),
            })),
          };
        case 'TypeAssertionExpression':
          return { ...expr, expression: rewriteExpr(expr.expression) };
        case 'InterpolatedStringLiteral':
          return {
            ...expr,
            parts: expr.parts.map((p) =>
              p.kind === 'expr' && p.expression ? { ...p, expression: rewriteExpr(p.expression) } : p,
            ),
          };
        default:
          return expr;
      }
    }

    function rewriteBlock(stmts: Statement[]): Statement[] {
      return stmts.map((stmt) => {
        switch (stmt.type) {
          case 'LocalStatement':
            return { ...stmt, init: stmt.init.map(rewriteExpr) };
          case 'AssignmentStatement':
            return { ...stmt, variables: stmt.variables.map(rewriteExpr), init: stmt.init.map(rewriteExpr) };
          case 'CompoundAssignmentStatement':
            return { ...stmt, variable: rewriteExpr(stmt.variable), value: rewriteExpr(stmt.value) };
          case 'CallStatement':
            return { ...stmt, expression: rewriteExpr(stmt.expression) as typeof stmt.expression };
          case 'ReturnStatement':
            return { ...stmt, arguments: stmt.arguments.map(rewriteExpr) };
          case 'DoStatement':
            return { ...stmt, body: rewriteBlock(stmt.body) };
          case 'WhileStatement':
            return { ...stmt, condition: rewriteExpr(stmt.condition), body: rewriteBlock(stmt.body) };
          case 'RepeatStatement':
            return { ...stmt, body: rewriteBlock(stmt.body), condition: rewriteExpr(stmt.condition) };
          case 'IfStatement':
            return {
              ...stmt,
              clauses: stmt.clauses.map((c) => ({
                ...c,
                condition: c.condition ? rewriteExpr(c.condition) : undefined,
                body: rewriteBlock(c.body),
              })),
            };
          case 'NumericForStatement':
            return {
              ...stmt,
              start: rewriteExpr(stmt.start),
              end: rewriteExpr(stmt.end),
              step: stmt.step ? rewriteExpr(stmt.step) : undefined,
              body: rewriteBlock(stmt.body),
            };
          case 'GenericForStatement':
            return {
              ...stmt,
              iterators: stmt.iterators.map(rewriteExpr),
              body: rewriteBlock(stmt.body),
            };
          case 'FunctionDeclaration':
            return { ...stmt, body: rewriteBlock(stmt.body) };
          default:
            return stmt;
        }
      });
    }

    const poolStatement: LocalStatement = {
      type: 'LocalStatement',
      variables: [{ type: 'Identifier', name: poolVar }],
      init: [
        {
          type: 'TableConstructorExpression',
          fields: emittedValues.map((entry) => ({
            type: 'TableValue',
            value: encodeRawByteString(
              entry.value,
              entry.isByteEncoded,
              cipherKey,
              cipherStep,
              lcgMult,
              lcgInc,
            ),
          })),
        },
      ],
    };

    const revVar = '_zl_rev';
    const rotationPreamble =
      rot > 0
        ? `
local function ${revVar}(t, a, b)
  while a < b do
    t[a], t[b] = t[b], t[a]
    a = a + 1
    b = b - 1
  end
end
${revVar}(${poolVar}, 1, ${rot})
${revVar}(${poolVar}, ${rot + 1}, ${emittedValues.length})
${revVar}(${poolVar}, 1, ${emittedValues.length})
`
        : '';

    const preambleCode = `${rotationPreamble}
local _zb = string.byte
local _zc = string.char
local _zt = table.concat
local ${cacheVar} = {}
local function ${decodeFn}(idx)
  local realIdx = idx - ${indexBias}
  local hit = ${cacheVar}[realIdx]
  if hit ~= nil then
    return hit
  end
  local raw = ${poolVar}[realIdx]
  local iv1, iv2 = _zb(raw, 1, 2)
  local st = (iv1 * 257 + iv2 + ${cipherKey}) % 65536
  local prev = (iv1 + iv2) % 256
  local buf = {}
  local n = #raw
  for pos = 3, n do
    st = (st * ${lcgMult} + ${lcgInc}) % 65536
    local p = pos - 2
    local cur = _zb(raw, pos)
    buf[p] = _zc((cur - (st % 256) - p * ${cipherStep} - prev) % 256)
    prev = cur
  end
  local decoded = _zt(buf)
  ${cacheVar}[realIdx] = decoded
  return decoded
end
`;

    const preambleParsed = parseSource(preambleCode, ctx.target);
    const rewrittenBody = rewriteBlock(ast.body);

    // Keep top-level Luau type aliases before runtime statements
    const typeAliases = rewrittenBody.filter((s) => s.type === 'TypeAliasStatement');
    const runtimeBody = rewrittenBody.filter((s) => s.type !== 'TypeAliasStatement');

    ctx.stats.pooledConstants += rawValues.length;

    return {
      ast: {
        ...ast,
        body: [
          ...typeAliases,
          poolStatement,
          ...(preambleParsed.ast.body as Array<LocalStatement | FunctionDeclaration>),
          ...runtimeBody,
        ],
      },
      applied: true,
      diagnostics: [],
    };
  },
};
