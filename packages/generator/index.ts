import type { FormattingOptions } from '../core/types.ts';
import type {
  Chunk,
  Expression,
  FunctionDeclaration,
  Identifier,
  Statement,
  VarargLiteral,
} from '../frontend/shared/ast.ts';

export interface GenerateOptions {
  minify: boolean;
  formatting: FormattingOptions;
}

function escapeLuaString(value: string, quote: "'" | '"' = '"', isByteEncoded = false): string {
  let out = quote;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    const code = value.charCodeAt(i);
    if (isByteEncoded) {
      out += '\\' + String(code & 0xff).padStart(3, '0');
    } else if (ch === quote) out += '\\' + quote;
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (code < 32) out += '\\' + String(code).padStart(3, '0');
    else out += ch;
  }
  return out + quote;
}

const BINARY_PREC: Record<string, number> = {
  or: 1,
  and: 2,
  '<': 3,
  '>': 3,
  '<=': 3,
  '>=': 3,
  '~=': 3,
  '==': 3,
  '..': 4,
  '+': 6,
  '-': 6,
  '*': 7,
  '/': 7,
  '//': 7,
  '%': 7,
  '^': 9,
};

export function generateSource(chunk: Chunk, opts: GenerateOptions): string {
  const { minify, formatting } = opts;
  const indentUnit = minify ? '' : formatting.useTabs ? '\t' : ' '.repeat(formatting.indentSize);
  const sep = minify ? '' : ' ';
  const nl = minify ? ' ' : '\n';

  function indent(depth: number): string {
    return minify ? '' : indentUnit.repeat(depth);
  }

  function joinStatements(stmts: Statement[], depth: number): string {
    const rendered = stmts
      .filter((s) => s.type !== 'EmptyStatement')
      .map((s) => emitStatement(s, depth))
      .filter((s) => s.length > 0);
    if (!minify) return rendered.join('\n');
    let out = '';
    for (let i = 0; i < rendered.length; i++) {
      const curr = rendered[i];
      if (i > 0) {
        const prev = out;
        const lastChar = prev[prev.length - 1] ?? '';
        const firstChar = curr[0] ?? '';
        // Prevent ambiguous token merging or ambiguous call syntax in Lua (e.g. a = b (c)())
        const needsSemi =
          curr.startsWith('(') ||
          (/[A-Za-z0-9_]/.test(lastChar) && /[A-Za-z0-9_]/.test(firstChar));
        out += needsSemi ? (curr.startsWith('(') ? ';' : ' ') : '';
      }
      out += curr;
    }
    return out;
  }

  function emitIdentifier(id: Identifier, withType = false): string {
    if (withType && id.typeAnnotation && chunk.target === 'luau') {
      return `${id.name}:${sep}${id.typeAnnotation.raw}`;
    }
    return id.name;
  }

  function emitParams(params: Array<Identifier | VarargLiteral>): string {
    return params
      .map((p) => {
        if (p.type === 'VarargLiteral') {
          return p.typeAnnotation && chunk.target === 'luau' ? `...:${sep}${p.typeAnnotation.raw}` : '...';
        }
        return emitIdentifier(p, true);
      })
      .join(`,${sep}`);
  }

  function emitBlock(stmts: Statement[], depth: number): string {
    const filtered = stmts.filter((s) => s.type !== 'EmptyStatement');
    if (filtered.length === 0) return '';
    return joinStatements(filtered, depth);
  }

  function emitFunctionHeader(fn: FunctionDeclaration): string {
    const attrs =
      fn.attributes && fn.attributes.length > 0 && chunk.target === 'luau'
        ? fn.attributes.map((a) => `@${a}`).join(minify ? ' ' : '\n') + (minify ? ' ' : '\n')
        : '';
    const prefix = fn.isLocal ? 'local function ' : 'function ';
    const name = fn.identifier ? emitExpression(fn.identifier) : '';
    const generics = fn.generics && chunk.target === 'luau' ? fn.generics : '';
    const params = emitParams(fn.parameters);
    const ret = fn.returnType && chunk.target === 'luau' ? `:${sep}${fn.returnType.raw}` : '';
    return `${attrs}${prefix}${name}${generics}(${params})${ret}`;
  }

  function emitStatement(stmt: Statement, depth: number): string {
    const pad = indent(depth);
    const semi = formatting.semicolons === 'always' && !minify ? ';' : '';

    switch (stmt.type) {
      case 'EmptyStatement':
        return '';

      case 'TypeAliasStatement': {
        if (chunk.target !== 'luau') return '';
        const exp = stmt.exported ? 'export ' : '';
        const gen = stmt.generics ?? '';
        return `${pad}${exp}type ${stmt.name}${gen}${sep}=${sep}${stmt.definition}${semi}`;
      }

      case 'LocalStatement': {
        const vars = stmt.variables.map((v) => emitIdentifier(v, true)).join(`,${sep}`);
        if (stmt.init.length === 0) {
          return `${pad}local ${vars}${semi}`;
        }
        const vals = stmt.init.map((e) => emitExpression(e, 0, depth)).join(`,${sep}`);
        return `${pad}local ${vars}${sep}=${sep}${vals}${semi}`;
      }

      case 'AssignmentStatement': {
        const vars = stmt.variables.map((v) => emitExpression(v, 0, depth)).join(`,${sep}`);
        const vals = stmt.init.map((e) => emitExpression(e, 0, depth)).join(`,${sep}`);
        return `${pad}${vars}${sep}=${sep}${vals}${semi}`;
      }

      case 'CompoundAssignmentStatement': {
        const target = emitExpression(stmt.variable, 0, depth);
        const val = emitExpression(stmt.value, 0, depth);
        return `${pad}${target}${sep}${stmt.operator}${sep}${val}${semi}`;
      }

      case 'CallStatement':
        return `${pad}${emitExpression(stmt.expression, 0, depth)}${semi}`;

      case 'ReturnStatement': {
        if (stmt.arguments.length === 0) return `${pad}return${semi}`;
        const args = stmt.arguments.map((a) => emitExpression(a, 0, depth)).join(`,${sep}`);
        return `${pad}return ${args}${semi}`;
      }

      case 'BreakStatement':
        return `${pad}break${semi}`;

      case 'ContinueStatement':
        return `${pad}continue${semi}`;

      case 'DoStatement': {
        const body = emitBlock(stmt.body, depth + 1);
        if (!body) return `${pad}do${nl}${pad}end`;
        return `${pad}do${nl}${body}${nl}${pad}end`;
      }

      case 'WhileStatement': {
        const cond = emitExpression(stmt.condition, 0, depth);
        const body = emitBlock(stmt.body, depth + 1);
        if (!body) return `${pad}while ${cond} do${nl}${pad}end`;
        return `${pad}while ${cond} do${nl}${body}${nl}${pad}end`;
      }

      case 'RepeatStatement': {
        const cond = emitExpression(stmt.condition, 0, depth);
        const body = emitBlock(stmt.body, depth + 1);
        if (!body) return `${pad}repeat${nl}${pad}until ${cond}${semi}`;
        return `${pad}repeat${nl}${body}${nl}${pad}until ${cond}${semi}`;
      }

      case 'IfStatement': {
        const chunks: string[] = [];
        for (const clause of stmt.clauses) {
          if (clause.type === 'IfClause') {
            const cond = emitExpression(clause.condition!, 0, depth);
            const body = emitBlock(clause.body, depth + 1);
            chunks.push(`${pad}if ${cond} then${body ? nl + body : ''}`);
          } else if (clause.type === 'ElseifClause') {
            const cond = emitExpression(clause.condition!, 0, depth);
            const body = emitBlock(clause.body, depth + 1);
            chunks.push(`${pad}elseif ${cond} then${body ? nl + body : ''}`);
          } else {
            const body = emitBlock(clause.body, depth + 1);
            chunks.push(`${pad}else${body ? nl + body : ''}`);
          }
        }
        chunks.push(`${pad}end`);
        return chunks.join(nl);
      }

      case 'NumericForStatement': {
        const v = emitIdentifier(stmt.variable, true);
        const start = emitExpression(stmt.start, 0, depth);
        const end = emitExpression(stmt.end, 0, depth);
        const step = stmt.step ? `,${sep}${emitExpression(stmt.step, 0, depth)}` : '';
        const body = emitBlock(stmt.body, depth + 1);
        return `${pad}for ${v}${sep}=${sep}${start},${sep}${end}${step} do${body ? nl + body : ''}${nl}${pad}end`;
      }

      case 'GenericForStatement': {
        const vars = stmt.variables.map((v) => emitIdentifier(v, true)).join(`,${sep}`);
        const iters = stmt.iterators.map((i) => emitExpression(i, 0, depth)).join(`,${sep}`);
        const body = emitBlock(stmt.body, depth + 1);
        return `${pad}for ${vars} in ${iters} do${body ? nl + body : ''}${nl}${pad}end`;
      }

      case 'FunctionDeclaration': {
        const header = emitFunctionHeader(stmt);
        const body = emitBlock(stmt.body, depth + 1);
        const attrsPad = stmt.attributes?.length ? '' : pad;
        return `${attrsPad}${stmt.attributes?.length ? pad : ''}${header}${body ? nl + body : ''}${nl}${pad}end`.replace(
          new RegExp(`^${pad}${pad}`),
          pad,
        );
      }
    }
  }

  function emitExpression(expr: Expression, parentPrec = 0, depth = 0): string {
    switch (expr.type) {
      case 'Identifier':
        return expr.name;

      case 'NumericLiteral':
        return expr.raw;

      case 'StringLiteral':
        if (expr.quoteStyle === 'long' && (!minify || expr.skipConstantPool)) {
          return expr.raw;
        }
        return escapeLuaString(
          expr.value,
          expr.quoteStyle === 'single' ? "'" : '"',
          expr.isByteEncoded === true,
        );

      case 'InterpolatedStringLiteral': {
        let out = '`';
        for (const p of expr.parts) {
          if (p.kind === 'text') {
            out += (p.text ?? '').replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\{/g, '\\{');
          } else if (p.expression) {
            out += `{${emitExpression(p.expression, 0, depth)}}`;
          }
        }
        out += '`';
        return out;
      }

      case 'BooleanLiteral':
        return expr.value ? 'true' : 'false';

      case 'NilLiteral':
        return 'nil';

      case 'VarargLiteral':
        return '...';

      case 'ParenthesizedExpression':
        return `(${emitExpression(expr.expression, 0, depth)})`;

      case 'UnaryExpression': {
        const body = emitExpression(expr.argument, 8, depth);
        const space = expr.operator === 'not' ? ' ' : expr.operator === '-' && body.startsWith('-') ? ' ' : '';
        const res = `${expr.operator}${space}${body}`;
        return parentPrec > 8 ? `(${res})` : res;
      }

      case 'BinaryExpression': {
        const prec = BINARY_PREC[expr.operator] ?? 5;
        const isRightAssoc = expr.operator === '^' || expr.operator === '..';
        const left = emitExpression(expr.left, isRightAssoc ? prec + 1 : prec, depth);
        const right = emitExpression(expr.right, isRightAssoc ? prec : prec + 1, depth);
        const needsSpace = expr.operator === 'and' || expr.operator === 'or';
        const opSep = needsSpace ? ' ' : sep;
        const res = `${left}${opSep}${expr.operator}${opSep}${right}`;
        return prec < parentPrec ? `(${res})` : res;
      }

      case 'TypeAssertionExpression': {
        const inner = emitExpression(expr.expression, 0, depth);
        return `${inner}${sep}::${sep}${expr.typeAnnotation.raw}`;
      }

      case 'IfExpression': {
        const parts: string[] = [];
        for (let i = 0; i < expr.clauses.length; i++) {
          const c = expr.clauses[i];
          if (i === 0) {
            parts.push(`if ${emitExpression(c.condition!, 0, depth)} then ${emitExpression(c.value, 0, depth)}`);
          } else if (c.condition) {
            parts.push(`elseif ${emitExpression(c.condition, 0, depth)} then ${emitExpression(c.value, 0, depth)}`);
          } else {
            parts.push(`else ${emitExpression(c.value, 0, depth)}`);
          }
        }
        const res = parts.join(' ');
        return parentPrec > 0 ? `(${res})` : res;
      }

      case 'FunctionExpression': {
        const gen = expr.generics && chunk.target === 'luau' ? expr.generics : '';
        const params = emitParams(expr.parameters);
        const ret = expr.returnType && chunk.target === 'luau' ? `:${sep}${expr.returnType.raw}` : '';
        const body = emitBlock(expr.body, depth + 1);
        const pad = indent(depth);
        return `function${gen}(${params})${ret}${body ? nl + body : ''}${nl}${pad}end`;
      }

      case 'TableConstructorExpression': {
        if (expr.fields.length === 0) return '{}';
        const items = expr.fields.map((f) => {
          if (f.type === 'TableKey') {
            return `[${emitExpression(f.key, 0, depth)}]${sep}=${sep}${emitExpression(f.value, 0, depth)}`;
          }
          if (f.type === 'TableKeyString') {
            return `${f.key.name}${sep}=${sep}${emitExpression(f.value, 0, depth)}`;
          }
          return emitExpression(f.value, 0, depth);
        });
        return `{${items.join(`,${sep}`)}}`;
      }

      case 'MemberExpression': {
        const baseNeedsParens =
          expr.base.type === 'BinaryExpression' ||
          expr.base.type === 'UnaryExpression' ||
          expr.base.type === 'FunctionExpression' ||
          expr.base.type === 'TableConstructorExpression' ||
          expr.base.type === 'StringLiteral' ||
          expr.base.type === 'NumericLiteral';
        const baseStr = baseNeedsParens
          ? `(${emitExpression(expr.base, 0, depth)})`
          : emitExpression(expr.base, 11, depth);
        return `${baseStr}${expr.indexer}${expr.identifier.name}`;
      }

      case 'IndexExpression': {
        const baseNeedsParens =
          expr.base.type === 'BinaryExpression' ||
          expr.base.type === 'UnaryExpression' ||
          expr.base.type === 'FunctionExpression' ||
          expr.base.type === 'TableConstructorExpression';
        const baseStr = baseNeedsParens
          ? `(${emitExpression(expr.base, 0, depth)})`
          : emitExpression(expr.base, 11, depth);
        return `${baseStr}[${emitExpression(expr.index, 0, depth)}]`;
      }

      case 'CallExpression': {
        const baseNeedsParens =
          expr.base.type === 'FunctionExpression' ||
          expr.base.type === 'BinaryExpression' ||
          expr.base.type === 'UnaryExpression';
        const baseStr = baseNeedsParens
          ? `(${emitExpression(expr.base, 0, depth)})`
          : emitExpression(expr.base, 11, depth);
        const args = expr.arguments.map((a) => emitExpression(a, 0, depth)).join(`,${sep}`);
        return `${baseStr}(${args})`;
      }

      case 'MethodCallExpression': {
        const baseNeedsParens =
          expr.base.type === 'FunctionExpression' ||
          expr.base.type === 'BinaryExpression' ||
          expr.base.type === 'UnaryExpression' ||
          expr.base.type === 'TableConstructorExpression' ||
          expr.base.type === 'StringLiteral';
        const baseStr = baseNeedsParens
          ? `(${emitExpression(expr.base, 0, depth)})`
          : emitExpression(expr.base, 11, depth);
        const args = expr.arguments.map((a) => emitExpression(a, 0, depth)).join(`,${sep}`);
        return `${baseStr}:${expr.method.name}(${args})`;
      }
    }
  }

  let headerComment = '';
  if (!minify && formatting.preserveComments && chunk.comments.length > 0) {
    const topComments = chunk.comments
      .filter((c) => (c.span?.start.line ?? 99999) <= 3)
      .map((c) => (c.isLong ? `--[[${c.value}]]` : `--${c.value}`));
    if (topComments.length > 0) {
      headerComment = topComments.join('\n') + '\n';
    }
  }

  return headerComment + joinStatements(chunk.body, 0);
}
