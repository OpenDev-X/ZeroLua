import crypto from 'node:crypto';
import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import { parseSource } from '../../frontend/index.ts';
import type {
  Chunk,
  Expression,
  Identifier,
  LocalStatement,
  Statement,
  StringLiteral,
} from '../../frontend/shared/ast.ts';

const OPCODE_NAMES = [
  'LOADK',
  'LOADK_ALT',
  'LOADBOOL',
  'LOADNIL',
  'GETLOCAL',
  'GETLOCAL_ALT',
  'SETLOCAL',
  'SETLOCAL_ALT',
  'NEWCELL',
  'NEWCELL_ALT',
  'GETUPVAL',
  'SETUPVAL',
  'GETGLOBAL',
  'GETGLOBAL_ALT',
  'SETGLOBAL',
  'GETGLOBAL_PROP',
  'NEWTABLE',
  'GETTABLE',
  'SETTABLE',
  'INITPROP',
  'INITARRAY',
  'GETPROP',
  'GETPROP_ALT',
  'SETPROP',
  'SELF',
  'ADD',
  'ADD_ALT',
  'ADDK',
  'SUB',
  'SUB_ALT',
  'SUBK',
  'MUL',
  'DIV',
  'IDIV',
  'MOD',
  'POW',
  'CONCAT',
  'EQ',
  'NEQ',
  'LT',
  'LE',
  'UNM',
  'NOT',
  'LEN',
  'TOSTR',
  'JMP',
  'JMP_ALT',
  'JMPF',
  'JMPF_ALT',
  'JMPF_PEEK',
  'JMPT_PEEK',
  'CALL',
  'CALL_ALT',
  'VARARG',
  'CLOSURE',
  'RETURN',
  'RETURN_ALT',
  'FORPREP',
  'FORCHECK',
  'FORADV',
  'TFOR_CALL',
  'LOCAL_ADDK',
  'LOCAL_SUBK',
  'LOCAL_GETPROP',
  'MOV_LOCAL',
  'SET_GETLOCAL',
  'LOADK_SETLOCAL',
  'GETLOCAL2',
  'GETLOCAL_RETURN1',
  'LOADK_RETURN1',
  'ADD_SETLOCAL',
  'SUB_SETLOCAL',
] as const;

type OpName = (typeof OPCODE_NAMES)[number];

const POLYMORPHIC_ALT: Partial<Record<OpName, OpName>> = {
  LOADK: 'LOADK_ALT',
  GETLOCAL: 'GETLOCAL_ALT',
  SETLOCAL: 'SETLOCAL_ALT',
  NEWCELL: 'NEWCELL_ALT',
  GETGLOBAL: 'GETGLOBAL_ALT',
  GETPROP: 'GETPROP_ALT',
  ADD: 'ADD_ALT',
  SUB: 'SUB_ALT',
  JMP: 'JMP_ALT',
  JMPF: 'JMPF_ALT',
  CALL: 'CALL_ALT',
  RETURN: 'RETURN_ALT',
};

type ConstValue =
  | { kind: 'nil' }
  | { kind: 'bool'; value: boolean }
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string };

interface UpvalDesc {
  fromUpval: boolean;
  index: number;
}

interface Instruction {
  op: OpName;
  a: number;
  b: number;
}

interface ProtoData {
  id: number;
  numParams: number;
  isVararg: boolean;
  numSlots: number;
  consts: ConstValue[];
  constMap: Map<string, number>;
  upvals: UpvalDesc[];
  upvalMap: Map<string, number>;
  code: Instruction[];
}

interface VarBinding {
  slot: number;
}

class CompilerScope {
  readonly parent: CompilerScope | null;
  readonly proto: ProtoData;
  readonly parentProtoScope: CompilerScope | null;
  readonly locals = new Map<string, VarBinding>();

  constructor(parent: CompilerScope | null, proto: ProtoData, parentProtoScope: CompilerScope | null) {
    this.parent = parent;
    this.proto = proto;
    this.parentProtoScope = parentProtoScope;
  }

  declareLocal(name: string): number {
    const slot = ++this.proto.numSlots;
    this.locals.set(name, { slot });
    return slot;
  }

  allocTemp(): number {
    return ++this.proto.numSlots;
  }

  resolveLocalInSameProto(name: string): number | null {
    let cur: CompilerScope | null = this;
    while (cur && cur.proto === this.proto) {
      const hit = cur.locals.get(name);
      if (hit) return hit.slot;
      cur = cur.parent;
    }
    return null;
  }

  resolveUpvalue(name: string): number | null {
    if (!this.parentProtoScope) return null;

    const localSlot = this.parentProtoScope.resolveLocalInSameProto(name);
    if (localSlot !== null) {
      const key = `L:${localSlot}`;
      const existing = this.proto.upvalMap.get(key);
      if (existing !== undefined) return existing;
      const idx = this.proto.upvals.length + 1;
      this.proto.upvalMap.set(key, idx);
      this.proto.upvals.push({ fromUpval: false, index: localSlot });
      return idx;
    }

    const parentUpval = this.parentProtoScope.resolveUpvalue(name);
    if (parentUpval !== null) {
      const key = `U:${parentUpval}`;
      const existing = this.proto.upvalMap.get(key);
      if (existing !== undefined) return existing;
      const idx = this.proto.upvals.length + 1;
      this.proto.upvalMap.set(key, idx);
      this.proto.upvals.push({ fromUpval: true, index: parentUpval });
      return idx;
    }

    return null;
  }
}

interface LoopPatchContext {
  breakJumps: number[];
  continueJumps: number[];
}

function isMultiValueExpr(expr: Expression): boolean {
  return (
    expr.type === 'CallExpression' ||
    expr.type === 'MethodCallExpression' ||
    expr.type === 'VarargLiteral'
  );
}

function choosePolymorphicOp(base: OpName): OpName {
  const alt = POLYMORPHIC_ALT[base];
  if (alt && crypto.randomInt(0, 2) === 1) {
    return alt;
  }
  return base;
}

function addProtoConst(proto: ProtoData, c: ConstValue): number {
  let key: string;
  if (c.kind === 'nil') key = 'N';
  else if (c.kind === 'bool') key = `B:${c.value ? 1 : 0}`;
  else if (c.kind === 'num') key = `D:${Object.is(c.value, -0) ? '-0' : String(c.value)}`;
  else key = `S:${c.value}`;

  const hit = proto.constMap.get(key);
  if (hit !== undefined) return hit;
  const idx = proto.consts.length + 1;
  proto.constMap.set(key, idx);
  proto.consts.push(c);
  return idx;
}

function compileAstToProtos(stmts: Statement[]): ProtoData[] {
  const protos: ProtoData[] = [];

  function createProto(numParams: number, isVararg: boolean): ProtoData {
    const p: ProtoData = {
      id: protos.length + 1,
      numParams,
      isVararg,
      numSlots: 0,
      consts: [],
      constMap: new Map(),
      upvals: [],
      upvalMap: new Map(),
      code: [],
    };
    protos.push(p);
    return p;
  }

  function addConst(proto: ProtoData, c: ConstValue): number {
    return addProtoConst(proto, c);
  }

  function emit(proto: ProtoData, op: OpName, a = 0, b = 0): number {
    proto.code.push({ op: choosePolymorphicOp(op), a, b });
    return proto.code.length;
  }

  function compileProtoBody(
    params: Array<Identifier | { type: 'VarargLiteral' }>,
    body: Statement[],
    parentScope: CompilerScope | null,
    isMethod = false,
  ): ProtoData {
    const paramNames: string[] = [];
    if (isMethod) paramNames.push('self');
    let isVararg = false;
    for (const p of params) {
      if (p.type === 'VarargLiteral') isVararg = true;
      else paramNames.push(p.name);
    }
    const proto = createProto(paramNames.length, isVararg);
    const fnScope = new CompilerScope(null, proto, parentScope);
    for (const name of paramNames) fnScope.declareLocal(name);

    const loopStack: LoopPatchContext[] = [];
    compileStmts(body, fnScope, loopStack);
    emit(proto, 'RETURN', 0, 0);
    return proto;
  }

  function compileExprInScope(expr: Expression, scope: CompilerScope, want = 1): void {
    const proto = scope.proto;

    function pad(produced: number): void {
      if (want > produced) emit(proto, 'LOADNIL', want - produced, 0);
    }

    switch (expr.type) {
      case 'NilLiteral':
        emit(proto, 'LOADNIL', 1, 0);
        pad(1);
        break;
      case 'BooleanLiteral':
        emit(proto, 'LOADBOOL', expr.value ? 1 : 0, 0);
        pad(1);
        break;
      case 'NumericLiteral':
        emit(proto, 'LOADK', addConst(proto, { kind: 'num', value: expr.value }), 0);
        pad(1);
        break;
      case 'StringLiteral':
        emit(proto, 'LOADK', addConst(proto, { kind: 'str', value: expr.value }), 0);
        pad(1);
        break;
      case 'VarargLiteral':
        emit(proto, 'VARARG', want, 0);
        break;
      case 'ParenthesizedExpression':
        compileExprInScope(expr.expression, scope, 1);
        pad(1);
        break;
      case 'TypeAssertionExpression':
        compileExprInScope(expr.expression, scope, want);
        break;
      case 'Identifier': {
        const localSlot = scope.resolveLocalInSameProto(expr.name);
        if (localSlot !== null) {
          emit(proto, 'GETLOCAL', localSlot, 0);
        } else {
          const upIdx = scope.resolveUpvalue(expr.name);
          if (upIdx !== null) emit(proto, 'GETUPVAL', upIdx, 0);
          else emit(proto, 'GETGLOBAL', addConst(proto, { kind: 'str', value: expr.name }), 0);
        }
        pad(1);
        break;
      }
      case 'MemberExpression': {
        // Superinstruction: global.prop -> GETGLOBAL_PROP in 1 opcode
        if (
          expr.base.type === 'Identifier' &&
          scope.resolveLocalInSameProto(expr.base.name) === null &&
          scope.resolveUpvalue(expr.base.name) === null
        ) {
          const gIdx = addConst(proto, { kind: 'str', value: expr.base.name });
          const pIdx = addConst(proto, { kind: 'str', value: expr.identifier.name });
          emit(proto, 'GETGLOBAL_PROP', gIdx, pIdx);
          pad(1);
          break;
        }
        compileExprInScope(expr.base, scope, 1);
        emit(proto, 'GETPROP', addConst(proto, { kind: 'str', value: expr.identifier.name }), 0);
        pad(1);
        break;
      }
      case 'IndexExpression':
        compileExprInScope(expr.base, scope, 1);
        compileExprInScope(expr.index, scope, 1);
        emit(proto, 'GETTABLE', 0, 0);
        pad(1);
        break;
      case 'UnaryExpression':
        compileExprInScope(expr.argument, scope, 1);
        emit(proto, expr.operator === '-' ? 'UNM' : expr.operator === 'not' ? 'NOT' : 'LEN', 0, 0);
        pad(1);
        break;
      case 'BinaryExpression': {
        if (expr.operator === 'and') {
          compileExprInScope(expr.left, scope, 1);
          const jmpPc = emit(proto, 'JMPF_PEEK', 0, 0);
          compileExprInScope(expr.right, scope, 1);
          proto.code[jmpPc - 1].a = proto.code.length + 1;
          pad(1);
          break;
        }
        if (expr.operator === 'or') {
          compileExprInScope(expr.left, scope, 1);
          const jmpPc = emit(proto, 'JMPT_PEEK', 0, 0);
          compileExprInScope(expr.right, scope, 1);
          proto.code[jmpPc - 1].a = proto.code.length + 1;
          pad(1);
          break;
        }
        // Superinstructions: ADDK / SUBK when RHS is NumericLiteral
        if (expr.operator === '+' && expr.right.type === 'NumericLiteral') {
          compileExprInScope(expr.left, scope, 1);
          emit(proto, 'ADDK', addConst(proto, { kind: 'num', value: expr.right.value }), 0);
          pad(1);
          break;
        }
        if (expr.operator === '-' && expr.right.type === 'NumericLiteral') {
          compileExprInScope(expr.left, scope, 1);
          emit(proto, 'SUBK', addConst(proto, { kind: 'num', value: expr.right.value }), 0);
          pad(1);
          break;
        }
        if (expr.operator === '>') {
          compileExprInScope(expr.right, scope, 1);
          compileExprInScope(expr.left, scope, 1);
          emit(proto, 'LT', 0, 0);
          pad(1);
          break;
        }
        if (expr.operator === '>=') {
          compileExprInScope(expr.right, scope, 1);
          compileExprInScope(expr.left, scope, 1);
          emit(proto, 'LE', 0, 0);
          pad(1);
          break;
        }
        compileExprInScope(expr.left, scope, 1);
        compileExprInScope(expr.right, scope, 1);
        const opMap: Record<string, OpName> = {
          '+': 'ADD',
          '-': 'SUB',
          '*': 'MUL',
          '/': 'DIV',
          '//': 'IDIV',
          '%': 'MOD',
          '^': 'POW',
          '..': 'CONCAT',
          '==': 'EQ',
          '~=': 'NEQ',
          '<': 'LT',
          '<=': 'LE',
        };
        emit(proto, opMap[expr.operator] ?? 'ADD', 0, 0);
        pad(1);
        break;
      }
      case 'CallExpression':
        compileExprInScope(expr.base, scope, 1);
        for (let i = 0; i < expr.arguments.length; i++) {
          compileExprInScope(expr.arguments[i], scope, i === expr.arguments.length - 1 ? -1 : 1);
        }
        emit(proto, 'CALL', expr.arguments.length, want);
        break;
      case 'MethodCallExpression':
        compileExprInScope(expr.base, scope, 1);
        emit(proto, 'SELF', addConst(proto, { kind: 'str', value: expr.method.name }), 0);
        for (let i = 0; i < expr.arguments.length; i++) {
          compileExprInScope(expr.arguments[i], scope, i === expr.arguments.length - 1 ? -1 : 1);
        }
        emit(proto, 'CALL', expr.arguments.length + 1, want);
        break;
      case 'TableConstructorExpression': {
        emit(proto, 'NEWTABLE', 0, 0);
        let nextArrayIdx = 1;
        let i = 0;
        while (i < expr.fields.length) {
          const f = expr.fields[i];
          if (f.type === 'TableValue') {
            let batchCount = 0;
            while (i + batchCount < expr.fields.length && expr.fields[i + batchCount].type === 'TableValue') {
              batchCount++;
            }
            const batchIsAtEnd = i + batchCount === expr.fields.length;
            for (let j = 0; j < batchCount; j++) {
              const isOpen = batchIsAtEnd && j === batchCount - 1;
              compileExprInScope(expr.fields[i + j].value, scope, isOpen ? -1 : 1);
            }
            emit(proto, 'INITARRAY', nextArrayIdx, batchCount);
            nextArrayIdx += batchCount;
            i += batchCount;
          } else if (f.type === 'TableKeyString') {
            compileExprInScope(f.value, scope, 1);
            emit(proto, 'INITPROP', addConst(proto, { kind: 'str', value: f.key.name }), 0);
            i++;
          } else {
            const tblSlot = scope.allocTemp();
            emit(proto, 'NEWCELL', tblSlot, 0);
            emit(proto, 'GETLOCAL', tblSlot, 0);
            compileExprInScope(f.key, scope, 1);
            compileExprInScope(f.value, scope, 1);
            emit(proto, 'SETTABLE', 0, 0);
            emit(proto, 'GETLOCAL', tblSlot, 0);
            i++;
          }
        }
        pad(1);
        break;
      }
      case 'FunctionExpression': {
        const child = compileProtoBody(expr.parameters, expr.body, scope, false);
        emit(proto, 'CLOSURE', child.id, 0);
        pad(1);
        break;
      }
      case 'IfExpression': {
        const endJumps: number[] = [];
        for (const clause of expr.clauses) {
          if (clause.condition) {
            compileExprInScope(clause.condition, scope, 1);
            const jf = emit(proto, 'JMPF', 0, 0);
            compileExprInScope(clause.value, scope, 1);
            endJumps.push(emit(proto, 'JMP', 0, 0));
            proto.code[jf - 1].a = proto.code.length + 1;
          } else {
            compileExprInScope(clause.value, scope, 1);
          }
        }
        const endPc = proto.code.length + 1;
        for (const jp of endJumps) proto.code[jp - 1].a = endPc;
        pad(1);
        break;
      }
      case 'InterpolatedStringLiteral':
        if (expr.parts.length === 0) {
          emit(proto, 'LOADK', addConst(proto, { kind: 'str', value: '' }), 0);
        } else {
          expr.parts.forEach((p, idx) => {
            if (p.kind === 'text') {
              emit(proto, 'LOADK', addConst(proto, { kind: 'str', value: p.text ?? '' }), 0);
            } else if (p.expression) {
              compileExprInScope(p.expression, scope, 1);
              emit(proto, 'TOSTR', 0, 0);
            }
            if (idx > 0) emit(proto, 'CONCAT', 0, 0);
          });
        }
        pad(1);
        break;
    }
  }

  function compileInitListInScope(exprs: Expression[], scope: CompilerScope, expectedCount: number): void {
    const proto = scope.proto;
    if (exprs.length === 0) {
      if (expectedCount > 0) emit(proto, 'LOADNIL', expectedCount, 0);
      return;
    }
    for (let i = 0; i < exprs.length; i++) {
      const expr = exprs[i];
      if (i < exprs.length - 1) {
        compileExprInScope(expr, scope, 1);
      } else {
        const remaining = expectedCount - i;
        if (remaining > 1) {
          if (isMultiValueExpr(expr)) {
            compileExprInScope(expr, scope, remaining);
          } else {
            compileExprInScope(expr, scope, 1);
            emit(proto, 'LOADNIL', remaining - 1, 0);
          }
        } else {
          compileExprInScope(expr, scope, 1);
        }
      }
    }
  }

  function assignFromStack(name: string, scope: CompilerScope): void {
    const proto = scope.proto;
    const localSlot = scope.resolveLocalInSameProto(name);
    if (localSlot !== null) {
      emit(proto, 'SETLOCAL', localSlot, 0);
      return;
    }
    const upIdx = scope.resolveUpvalue(name);
    if (upIdx !== null) {
      emit(proto, 'SETUPVAL', upIdx, 0);
      return;
    }
    emit(proto, 'SETGLOBAL', addConst(proto, { kind: 'str', value: name }), 0);
  }

  function compileStmts(list: Statement[], scope: CompilerScope, loopStack: LoopPatchContext[]): void {
    const proto = scope.proto;
    for (const stmt of list) {
      switch (stmt.type) {
        case 'EmptyStatement':
        case 'TypeAliasStatement':
          break;

        case 'LocalStatement': {
          compileInitListInScope(stmt.init, scope, stmt.variables.length);
          const excess = Math.max(0, stmt.init.length - stmt.variables.length);
          const slots = stmt.variables.map((v) => scope.declareLocal(v.name));
          for (let e = 0; e < excess; e++) {
            const tmp = scope.allocTemp();
            emit(proto, 'NEWCELL', tmp, 0);
          }
          for (let i = slots.length - 1; i >= 0; i--) {
            emit(proto, 'NEWCELL', slots[i], 0);
          }
          break;
        }

        case 'AssignmentStatement': {
          interface PreparedLhs {
            kind: 'id' | 'prop' | 'index';
            name?: string;
            baseSlot?: number;
            keySlot?: number;
            propIdx?: number;
          }
          const prepared: PreparedLhs[] = [];
          for (const target of stmt.variables) {
            if (target.type === 'Identifier') {
              prepared.push({ kind: 'id', name: target.name });
            } else if (target.type === 'MemberExpression') {
              const baseSlot = scope.allocTemp();
              compileExprInScope(target.base, scope, 1);
              emit(proto, 'NEWCELL', baseSlot, 0);
              prepared.push({
                kind: 'prop',
                baseSlot,
                propIdx: addConst(proto, { kind: 'str', value: target.identifier.name }),
              });
            } else if (target.type === 'IndexExpression') {
              const baseSlot = scope.allocTemp();
              const keySlot = scope.allocTemp();
              compileExprInScope(target.base, scope, 1);
              emit(proto, 'NEWCELL', baseSlot, 0);
              compileExprInScope(target.index, scope, 1);
              emit(proto, 'NEWCELL', keySlot, 0);
              prepared.push({ kind: 'index', baseSlot, keySlot });
            }
          }

          compileInitListInScope(stmt.init, scope, prepared.length);
          const excess = Math.max(0, stmt.init.length - prepared.length);
          for (let e = 0; e < excess; e++) {
            const tmp = scope.allocTemp();
            emit(proto, 'NEWCELL', tmp, 0);
          }

          for (let i = prepared.length - 1; i >= 0; i--) {
            const p = prepared[i];
            if (p.kind === 'id') {
              assignFromStack(p.name!, scope);
            } else if (p.kind === 'prop') {
              const valSlot = scope.allocTemp();
              emit(proto, 'NEWCELL', valSlot, 0);
              emit(proto, 'GETLOCAL', p.baseSlot!, 0);
              emit(proto, 'GETLOCAL', valSlot, 0);
              emit(proto, 'SETPROP', p.propIdx!, 0);
            } else {
              const valSlot = scope.allocTemp();
              emit(proto, 'NEWCELL', valSlot, 0);
              emit(proto, 'GETLOCAL', p.baseSlot!, 0);
              emit(proto, 'GETLOCAL', p.keySlot!, 0);
              emit(proto, 'GETLOCAL', valSlot, 0);
              emit(proto, 'SETTABLE', 0, 0);
            }
          }
          break;
        }

        case 'CompoundAssignmentStatement': {
          const opMap: Record<string, OpName> = {
            '+=': 'ADD',
            '-=': 'SUB',
            '*=': 'MUL',
            '/=': 'DIV',
            '//=': 'IDIV',
            '%=': 'MOD',
            '^=': 'POW',
            '..=': 'CONCAT',
          };
          const opName = opMap[stmt.operator] ?? 'ADD';
          const target = stmt.variable;
          if (target.type === 'Identifier') {
            compileExprInScope(target, scope, 1);
            compileExprInScope(stmt.value, scope, 1);
            emit(proto, opName, 0, 0);
            assignFromStack(target.name, scope);
          } else if (target.type === 'MemberExpression') {
            const baseSlot = scope.allocTemp();
            compileExprInScope(target.base, scope, 1);
            emit(proto, 'NEWCELL', baseSlot, 0);
            const propIdx = addConst(proto, { kind: 'str', value: target.identifier.name });
            emit(proto, 'GETLOCAL', baseSlot, 0);
            emit(proto, 'GETLOCAL', baseSlot, 0);
            emit(proto, 'GETPROP', propIdx, 0);
            compileExprInScope(stmt.value, scope, 1);
            emit(proto, opName, 0, 0);
            emit(proto, 'SETPROP', propIdx, 0);
          } else if (target.type === 'IndexExpression') {
            const baseSlot = scope.allocTemp();
            const keySlot = scope.allocTemp();
            compileExprInScope(target.base, scope, 1);
            emit(proto, 'NEWCELL', baseSlot, 0);
            compileExprInScope(target.index, scope, 1);
            emit(proto, 'NEWCELL', keySlot, 0);
            emit(proto, 'GETLOCAL', baseSlot, 0);
            emit(proto, 'GETLOCAL', keySlot, 0);
            emit(proto, 'GETLOCAL', baseSlot, 0);
            emit(proto, 'GETLOCAL', keySlot, 0);
            emit(proto, 'GETTABLE', 0, 0);
            compileExprInScope(stmt.value, scope, 1);
            emit(proto, opName, 0, 0);
            emit(proto, 'SETTABLE', 0, 0);
          }
          break;
        }

        case 'CallStatement':
          compileExprInScope(stmt.expression, scope, 0);
          break;

        case 'FunctionDeclaration': {
          if (stmt.isLocal && stmt.identifier?.type === 'Identifier') {
            const slot = scope.declareLocal(stmt.identifier.name);
            emit(proto, 'LOADNIL', 1, 0);
            emit(proto, 'NEWCELL', slot, 0);
            const child = compileProtoBody(stmt.parameters, stmt.body, scope, false);
            emit(proto, 'CLOSURE', child.id, 0);
            emit(proto, 'SETLOCAL', slot, 0);
          } else if (stmt.identifier?.type === 'Identifier') {
            const child = compileProtoBody(stmt.parameters, stmt.body, scope, stmt.isMethod);
            emit(proto, 'CLOSURE', child.id, 0);
            assignFromStack(stmt.identifier.name, scope);
          } else if (stmt.identifier?.type === 'MemberExpression') {
            compileExprInScope(stmt.identifier.base, scope, 1);
            const child = compileProtoBody(stmt.parameters, stmt.body, scope, stmt.isMethod);
            emit(proto, 'CLOSURE', child.id, 0);
            emit(proto, 'SETPROP', addConst(proto, { kind: 'str', value: stmt.identifier.identifier.name }), 0);
          }
          break;
        }

        case 'ReturnStatement': {
          for (let i = 0; i < stmt.arguments.length; i++) {
            compileExprInScope(stmt.arguments[i], scope, i === stmt.arguments.length - 1 ? -1 : 1);
          }
          emit(proto, 'RETURN', stmt.arguments.length, 0);
          break;
        }

        case 'DoStatement': {
          const blockScope = new CompilerScope(scope, proto, scope.parentProtoScope);
          compileStmts(stmt.body, blockScope, loopStack);
          break;
        }

        case 'WhileStatement': {
          const loopStart = proto.code.length + 1;
          compileExprInScope(stmt.condition, scope, 1);
          const exitJump = emit(proto, 'JMPF', 0, 0);
          const loopCtx: LoopPatchContext = { breakJumps: [], continueJumps: [] };
          loopStack.push(loopCtx);
          const bodyScope = new CompilerScope(scope, proto, scope.parentProtoScope);
          compileStmts(stmt.body, bodyScope, loopStack);
          loopStack.pop();
          emit(proto, 'JMP', loopStart, 0);
          const exitPc = proto.code.length + 1;
          proto.code[exitJump - 1].a = exitPc;
          for (const bp of loopCtx.breakJumps) proto.code[bp - 1].a = exitPc;
          for (const cp of loopCtx.continueJumps) proto.code[cp - 1].a = loopStart;
          break;
        }

        case 'RepeatStatement': {
          const loopStart = proto.code.length + 1;
          const loopCtx: LoopPatchContext = { breakJumps: [], continueJumps: [] };
          loopStack.push(loopCtx);
          const repScope = new CompilerScope(scope, proto, scope.parentProtoScope);
          compileStmts(stmt.body, repScope, loopStack);
          loopStack.pop();
          const condPc = proto.code.length + 1;
          for (const cp of loopCtx.continueJumps) proto.code[cp - 1].a = condPc;
          compileExprInScope(stmt.condition, repScope, 1);
          emit(proto, 'JMPF', loopStart, 0);
          const exitPc = proto.code.length + 1;
          for (const bp of loopCtx.breakJumps) proto.code[bp - 1].a = exitPc;
          break;
        }

        case 'BreakStatement': {
          const top = loopStack[loopStack.length - 1];
          if (top) top.breakJumps.push(emit(proto, 'JMP', 0, 0));
          break;
        }

        case 'ContinueStatement': {
          const top = loopStack[loopStack.length - 1];
          if (top) top.continueJumps.push(emit(proto, 'JMP', 0, 0));
          break;
        }

        case 'IfStatement': {
          const endJumps: number[] = [];
          for (const clause of stmt.clauses) {
            if (clause.condition) {
              compileExprInScope(clause.condition, scope, 1);
              const jf = emit(proto, 'JMPF', 0, 0);
              const clauseScope = new CompilerScope(scope, proto, scope.parentProtoScope);
              compileStmts(clause.body, clauseScope, loopStack);
              endJumps.push(emit(proto, 'JMP', 0, 0));
              proto.code[jf - 1].a = proto.code.length + 1;
            } else {
              const clauseScope = new CompilerScope(scope, proto, scope.parentProtoScope);
              compileStmts(clause.body, clauseScope, loopStack);
            }
          }
          const endPc = proto.code.length + 1;
          for (const jp of endJumps) proto.code[jp - 1].a = endPc;
          break;
        }

        case 'NumericForStatement': {
          const baseSlot = scope.allocTemp();
          scope.allocTemp();
          scope.allocTemp();
          compileExprInScope(stmt.start, scope, 1);
          compileExprInScope(stmt.end, scope, 1);
          if (stmt.step) compileExprInScope(stmt.step, scope, 1);
          else emit(proto, 'LOADK', addConst(proto, { kind: 'num', value: 1 }), 0);
          emit(proto, 'FORPREP', baseSlot, 0);
          const checkPc = emit(proto, 'FORCHECK', baseSlot, 0);
          const bodyScope = new CompilerScope(scope, proto, scope.parentProtoScope);
          const loopVarSlot = bodyScope.declareLocal(stmt.variable.name);
          emit(proto, 'NEWCELL', loopVarSlot, 0);
          const loopCtx: LoopPatchContext = { breakJumps: [], continueJumps: [] };
          loopStack.push(loopCtx);
          compileStmts(stmt.body, bodyScope, loopStack);
          loopStack.pop();
          const advPc = emit(proto, 'FORADV', baseSlot, checkPc);
          const exitPc = proto.code.length + 1;
          proto.code[checkPc - 1].b = exitPc;
          for (const bp of loopCtx.breakJumps) proto.code[bp - 1].a = exitPc;
          for (const cp of loopCtx.continueJumps) proto.code[cp - 1].a = advPc;
          break;
        }

        case 'GenericForStatement': {
          const iterBase = scope.allocTemp();
          scope.allocTemp();
          scope.allocTemp();
          compileInitListInScope(stmt.iterators, scope, 3);
          const excess = Math.max(0, stmt.iterators.length - 3);
          for (let e = 0; e < excess; e++) {
            const tmp = scope.allocTemp();
            emit(proto, 'NEWCELL', tmp, 0);
          }
          emit(proto, 'NEWCELL', iterBase + 2, 0);
          emit(proto, 'NEWCELL', iterBase + 1, 0);
          emit(proto, 'NEWCELL', iterBase, 0);

          const loopStart = proto.code.length + 1;
          emit(proto, 'TFOR_CALL', iterBase, stmt.variables.length);
          const exitJump = emit(proto, 'JMPF', 0, 0);

          const bodyScope = new CompilerScope(scope, proto, scope.parentProtoScope);
          const varSlots = stmt.variables.map((v) => bodyScope.declareLocal(v.name));
          for (let i = varSlots.length - 1; i >= 0; i--) {
            emit(proto, 'NEWCELL', varSlots[i], 0);
          }

          const loopCtx: LoopPatchContext = { breakJumps: [], continueJumps: [] };
          loopStack.push(loopCtx);
          compileStmts(stmt.body, bodyScope, loopStack);
          loopStack.pop();
          emit(proto, 'JMP', loopStart, 0);
          const exitPc = proto.code.length + 1;
          proto.code[exitJump - 1].a = exitPc;
          for (const bp of loopCtx.breakJumps) proto.code[bp - 1].a = exitPc;
          for (const cp of loopCtx.continueJumps) proto.code[cp - 1].a = loopStart;
          break;
        }
      }
    }
  }

  compileProtoBody([{ type: 'VarargLiteral' }], stmts, null, false);
  return protos;
}

class BytecodeWriter {
  private readonly bytes: number[] = [];

  u8(n: number): void {
    this.bytes.push(n & 0xff);
  }

  u32(n: number): void {
    const v = n >>> 0;
    this.bytes.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  }

  i32(n: number): void {
    this.u32((n | 0) + 0x80000000);
  }

  rawBytes(arr: number[]): void {
    this.u32(arr.length);
    for (let i = 0; i < arr.length; i++) {
      this.bytes.push(arr[i] & 0xff);
    }
  }

  str(s: string): void {
    const buf = Buffer.from(s, 'utf8');
    this.u32(buf.length);
    for (let i = 0; i < buf.length; i++) {
      this.bytes.push(buf[i]);
    }
  }

  appendChecksumCompressAndSplitEncrypt(
    lzEsc: number,
    seedA: number,
    multA: number,
    incA: number,
    stepA: number,
    seedB: number,
    multB: number,
    incB: number,
    stepB: number,
    alphabet85: string,
  ): { segA: string; segB: string } {
    let sum = 0;
    let h24 = 17;
    for (let i = 0; i < this.bytes.length; i++) {
      const b = this.bytes[i];
      sum = (sum + b * ((i % 13) + 1)) % 256;
      h24 = (h24 * 131 + b + 17) % 16777213;
    }
    const raw = [
      ...this.bytes,
      sum & 0xff,
      (h24 >>> 16) & 0xff,
      (h24 >>> 8) & 0xff,
      h24 & 0xff,
    ];

    // LuaObfuscatorV2-inspired pure-byte LZ77 backref compression
    const comp: number[] = [];
    let i = 0;
    while (i < raw.length) {
      let bestLen = 0;
      let bestDist = 0;
      const maxDist = Math.min(255, i);
      const maxLen = Math.min(63, raw.length - i);
      if (maxLen >= 4) {
        for (let d = 1; d <= maxDist; d++) {
          let len = 0;
          while (len < maxLen && raw[i - d + len] === raw[i + len]) {
            len++;
          }
          if (len >= 4 && len > bestLen) {
            bestLen = len;
            bestDist = d;
            if (bestLen === 63) break;
          }
        }
      }
      if (bestLen >= 4) {
        comp.push(lzEsc, bestLen, bestDist);
        i += bestLen;
      } else if (raw[i] === lzEsc) {
        comp.push(lzEsc, 0);
        i += 1;
      } else {
        comp.push(raw[i]);
        i += 1;
      }
    }

    // Luarmor-inspired dual interleaved segment cipher + shuffled Radix-85 packing
    let stA = seedA & 0xffff;
    let stB = seedB & 0xffff;
    const segABytes: number[] = [];
    const segBBytes: number[] = [];
    let idxA = 0;
    let idxB = 0;
    for (let p = 0; p < comp.length; p++) {
      if (p % 2 === 0) {
        idxA++;
        stA = (stA * multA + incA) % 65536;
        segABytes.push((comp[p] + (stA % 256) + idxA * stepA) % 256);
      } else {
        idxB++;
        stB = (stB * multB + incB) % 65536;
        segBBytes.push((comp[p] + (stB % 256) + idxB * stepB) % 256);
      }
    }
    return {
      segA: encodeRadix85(segABytes, alphabet85),
      segB: encodeRadix85(segBBytes, alphabet85),
    };
  }
}

function buildShuffledRadix85Alphabet(): string {
  const excluded = new Set(['"', "'", '\\', '[', ']', '`', '=']);
  const chars: string[] = [];
  for (let code = 33; code <= 126; code++) {
    const ch = String.fromCharCode(code);
    if (!excluded.has(ch)) chars.push(ch);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.slice(0, 85).join('');
}

function encodeRadix85(bytes: number[], alphabet: string): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 4) {
    const rem = Math.min(4, bytes.length - i);
    let v = 0;
    for (let k = 0; k < rem; k++) {
      v = v * 256 + (bytes[i + k] & 0xff);
    }
    const digits = rem + 1;
    for (let d = 0; d < digits; d++) {
      out += alphabet[v % 85];
      v = Math.floor(v / 85);
    }
  }
  return out;
}

interface DispatchEntry {
  id: number;
  body: string;
}

function buildBstDispatch(entries: DispatchEntry[], indent = '    '): string {
  if (entries.length === 1) {
    return `${indent}if op == ${entries[0].id} then\n${entries[0].body}\n${indent}end`;
  }
  if (entries.length === 2) {
    return `${indent}if op == ${entries[0].id} then\n${entries[0].body}\n${indent}elseif op == ${entries[1].id} then\n${entries[1].body}\n${indent}end`;
  }
  const mid = Math.floor(entries.length / 2);
  const pivot = entries[mid].id;
  const left = buildBstDispatch(entries.slice(0, mid), indent + '  ');
  const right = buildBstDispatch(entries.slice(mid), indent + '  ');
  return `${indent}if op < ${pivot} then\n${left}\n${indent}else\n${right}\n${indent}end`;
}

function isJumpA(op: OpName): boolean {
  return (
    op === 'JMP' ||
    op === 'JMP_ALT' ||
    op === 'JMPF' ||
    op === 'JMPF_ALT' ||
    op === 'JMPF_PEEK' ||
    op === 'JMPT_PEEK'
  );
}

function fuseSuperoperators(proto: ProtoData): number {
  const code = proto.code;
  const origLen = code.length;
  if (origLen < 2) return 0;

  const protectedPcs = new Set<number>([1]);
  for (let i = 0; i < origLen; i++) {
    const ins = code[i];
    if (isJumpA(ins.op)) protectedPcs.add(ins.a);
    else if (ins.op === 'FORCHECK' || ins.op === 'FORADV') protectedPcs.add(ins.b);
  }

  const fused: Instruction[] = [];
  const oldToFused = new Array<number>(origLen + 2).fill(0);
  let fusedCount = 0;

  let i = 0;
  while (i < origLen) {
    const pc1 = i + 1;
    const c1 = code[i];
    const c2 = i + 1 < origLen ? code[i + 1] : null;
    let combined: Instruction | null = null;

    if (c2 && !protectedPcs.has(pc1 + 1)) {
      const c1Local = c1.op === 'GETLOCAL' || c1.op === 'GETLOCAL_ALT';
      const c2Local = c2.op === 'GETLOCAL' || c2.op === 'GETLOCAL_ALT';
      const c1Set = c1.op === 'SETLOCAL' || c1.op === 'SETLOCAL_ALT';
      const c2Set = c2.op === 'SETLOCAL' || c2.op === 'SETLOCAL_ALT';
      const c1LoadK = c1.op === 'LOADK' || c1.op === 'LOADK_ALT';
      const c2GetProp = c2.op === 'GETPROP' || c2.op === 'GETPROP_ALT';
      const c2Ret1 = (c2.op === 'RETURN' || c2.op === 'RETURN_ALT') && c2.a === 1;
      const c1Add = c1.op === 'ADD' || c1.op === 'ADD_ALT';
      const c1Sub = c1.op === 'SUB' || c1.op === 'SUB_ALT';

      if (c1Local && c2.op === 'ADDK') {
        combined = { op: 'LOCAL_ADDK', a: c1.a, b: c2.a };
      } else if (c1Local && c2.op === 'SUBK') {
        combined = { op: 'LOCAL_SUBK', a: c1.a, b: c2.a };
      } else if (c1Local && c2GetProp) {
        combined = { op: 'LOCAL_GETPROP', a: c1.a, b: c2.a };
      } else if (c1Local && c2Ret1) {
        combined = { op: 'GETLOCAL_RETURN1', a: c1.a, b: 0 };
      } else if (c1LoadK && c2Ret1) {
        combined = { op: 'LOADK_RETURN1', a: c1.a, b: 0 };
      } else if (c1Add && c2Set) {
        combined = { op: 'ADD_SETLOCAL', a: c2.a, b: 0 };
      } else if (c1Sub && c2Set) {
        combined = { op: 'SUB_SETLOCAL', a: c2.a, b: 0 };
      } else if (c1Local && c2Set) {
        combined = { op: 'MOV_LOCAL', a: c1.a, b: c2.a };
      } else if (c1Set && c2Local) {
        combined = { op: 'SET_GETLOCAL', a: c1.a, b: c2.a };
      } else if (c1LoadK && c2Set) {
        combined = { op: 'LOADK_SETLOCAL', a: c1.a, b: c2.a };
      } else if (c1Local && c2Local) {
        combined = { op: 'GETLOCAL2', a: c1.a, b: c2.a };
      }
    }

    if (combined) {
      fused.push(combined);
      const newPc = fused.length;
      oldToFused[pc1] = newPc;
      oldToFused[pc1 + 1] = newPc;
      fusedCount++;
      i += 2;
    } else {
      fused.push(c1);
      oldToFused[pc1] = fused.length;
      i += 1;
    }
  }
  oldToFused[origLen + 1] = fused.length + 1;

  for (const ins of fused) {
    if (isJumpA(ins.op) && ins.a >= 1 && ins.a <= origLen + 1) {
      ins.a = oldToFused[ins.a];
    } else if ((ins.op === 'FORCHECK' || ins.op === 'FORADV') && ins.b >= 1 && ins.b <= origLen + 1) {
      ins.b = oldToFused[ins.b];
    }
  }

  proto.code = fused;
  return fusedCount;
}

function modInverse256(a: number): number {
  const odd = a & 0xff;
  for (let x = 1; x < 256; x += 2) {
    if (((odd * x) & 0xff) === 1) return x;
  }
  return 1;
}

function injectJunkInstructions(proto: ProtoData, maxGadgets: number): number {
  const origCode = proto.code;
  const origLen = origCode.length;
  if (origLen < 2 || maxGadgets <= 0) return 0;

  const insertBefore = new Set<number>([0]);
  if (maxGadgets > 1) {
    for (let i = 2; i < origLen; i++) {
      const op = origCode[i].op;
      if (
        op === 'RETURN' ||
        op === 'RETURN_ALT' ||
        op === 'GETLOCAL_RETURN1' ||
        op === 'LOADK_RETURN1'
      ) {
        insertBefore.add(i);
        if (insertBefore.size >= maxGadgets) break;
      }
    }
  }

  const smallVal = crypto.randomInt(7, 41);
  const bigVal = smallVal + crypto.randomInt(19, 137);
  const kBig = addProtoConst(proto, { kind: 'num', value: bigVal });
  const kSmall = addProtoConst(proto, { kind: 'num', value: smallVal });
  const constCount = Math.max(1, proto.consts.length);

  const newCode: Instruction[] = [];
  const oldToNew = new Array<number>(origLen + 2).fill(0);
  const fakeJmpPatchIndices: number[] = [];
  let injectedCount = 0;

  for (let i = 0; i < origLen; i++) {
    const oldPc = i + 1;

    if (insertBefore.has(i)) {
      const useOpaqueBranch = crypto.randomInt(0, 2) === 0;
      const gadgetStartIdx = newCode.length;

      if (useOpaqueBranch) {
        // Opaque false-guard: (big < small) == false -> jumps straight to real instruction, skipping dead CFG block
        newCode.push({ op: choosePolymorphicOp('LOADK'), a: kBig, b: 0 });
        newCode.push({ op: choosePolymorphicOp('LOADK'), a: kSmall, b: 0 });
        newCode.push({ op: 'LT', a: 0, b: 0 });
        const jmpfIdx = newCode.length;
        newCode.push({ op: choosePolymorphicOp('JMPF'), a: 0, b: 0 });

        newCode.push({ op: choosePolymorphicOp('LOADK'), a: crypto.randomInt(1, constCount + 1), b: 0 });
        if (proto.numSlots >= 1 && crypto.randomInt(0, 2) === 1) {
          newCode.push({ op: choosePolymorphicOp('GETLOCAL'), a: crypto.randomInt(1, proto.numSlots + 1), b: 0 });
        } else {
          newCode.push({ op: 'LOADBOOL', a: crypto.randomInt(0, 2), b: 0 });
        }
        const fakeEdgeIdx = newCode.length;
        newCode.push({ op: choosePolymorphicOp('JMP'), a: gadgetStartIdx + 2, b: 0 });

        const afterNewPc = newCode.length + 1;
        newCode[jmpfIdx].a = afterNewPc;
        fakeJmpPatchIndices.push(fakeEdgeIdx);
        injectedCount += 7;
      } else {
        // Dead bridge + unreachable decoy block with fake conditional & backward edge
        const bridgeIdx = newCode.length;
        newCode.push({ op: choosePolymorphicOp('JMP'), a: 0, b: 0 });

        newCode.push({ op: choosePolymorphicOp('LOADK'), a: crypto.randomInt(1, constCount + 1), b: 0 });
        newCode.push({ op: crypto.randomInt(0, 2) === 0 ? 'NOT' : 'UNM', a: 0, b: 0 });
        const deadCondIdx = newCode.length;
        newCode.push({ op: choosePolymorphicOp('JMPF'), a: gadgetStartIdx + 2, b: 0 });
        const fakeEdgeIdx = newCode.length;
        newCode.push({ op: choosePolymorphicOp('JMP'), a: gadgetStartIdx + 1, b: 0 });

        const afterNewPc = newCode.length + 1;
        newCode[bridgeIdx].a = afterNewPc;
        newCode[deadCondIdx].a = afterNewPc;
        fakeJmpPatchIndices.push(fakeEdgeIdx);
        injectedCount += 5;
      }
    }

    newCode.push(origCode[i]);
    oldToNew[oldPc] = newCode.length;
  }
  oldToNew[origLen + 1] = newCode.length + 1;

  for (let i = 0; i < origLen; i++) {
    const ins = origCode[i];
    if (isJumpA(ins.op) && ins.a >= 1 && ins.a <= origLen + 1) {
      ins.a = oldToNew[ins.a];
    } else if ((ins.op === 'FORCHECK' || ins.op === 'FORADV') && ins.b >= 1 && ins.b <= origLen + 1) {
      ins.b = oldToNew[ins.b];
    }
  }

  for (const idx of fakeJmpPatchIndices) {
    const target = oldToNew[crypto.randomInt(1, origLen + 1)] || idx + 2;
    newCode[idx].a = target;
  }

  proto.code = newCode;
  return injectedCount;
}

export const vmVirtualizerPlugin: TransformPlugin = {
  id: 'vm-virtualizer',
  name: 'Bytecode Virtual Machine (VM)',
  priority: 'P0',
  supportedTargets: ['lua51', 'luau'],
  description:
    'Compiles chunk logic into IronBrew2 superoperator-fused, NashaVM per-proto salted, per-proto opcode-permuted, CFG-junk-hardened, Byte-Flow PC-scrambled polymorphic bytecode executed by a BST-dispatched Pure-Lua VM.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.vmVirtualize;
  },
  run(ast: Chunk, ctx: TransformContext): TransformPassResult {
    const typeAliases = ast.body.filter((s) => s.type === 'TypeAliasStatement');
    const runtimeBody = ast.body.filter((s) => s.type !== 'TypeAliasStatement' && s.type !== 'EmptyStatement');

    if (runtimeBody.length === 0) {
      return { ast, applied: false, diagnostics: [] };
    }

    const protos = compileAstToProtos(runtimeBody);

    if (ctx.config.transforms.superoperators) {
      for (const p of protos) {
        ctx.stats.superoperatorsFused += fuseSuperoperators(p);
      }
    }

    for (let pIdx = 0; pIdx < protos.length; pIdx++) {
      ctx.stats.vmJunkInstructionsInjected += injectJunkInstructions(
        protos[pIdx],
        pIdx === 0 ? 2 : 1,
      );
    }

    const usedOpsSet = new Set<OpName>();
    for (const p of protos) {
      for (const ins of p.code) {
        usedOpsSet.add(ins.op);
      }
    }
    const usedOpsList = Array.from(usedOpsSet);
    if (usedOpsList.length === 0) {
      usedOpsList.push('RETURN');
    }

    // Randomize active real opcodes (including IronBrew2 superoperators) + 8 decoy opcodes in [5 .. 250]
    const poolNums: number[] = [];
    for (let n = 5; n <= 250; n++) poolNums.push(n);
    for (let i = poolNums.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      [poolNums[i], poolNums[j]] = [poolNums[j], poolNums[i]];
    }
    const opMap = {} as Record<OpName, number>;
    OPCODE_NAMES.forEach((name, idx) => {
      opMap[name] = poolNums[idx];
    });
    const decoyOpcodes = poolNums.slice(OPCODE_NAMES.length, OPCODE_NAMES.length + 8);

    const byteFlowEnabled = ctx.config.transforms.byteFlow;

    // Randomize instruction tuple slot layout ([op, a, b] or [op, a, b, next] for Byte-Flow)
    type TupleField = 'op' | 'a' | 'b' | 'next';
    const tuplePerm: TupleField[] = byteFlowEnabled ? ['op', 'a', 'b', 'next'] : ['op', 'a', 'b'];
    for (let i = tuplePerm.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      [tuplePerm[i], tuplePerm[j]] = [tuplePerm[j], tuplePerm[i]];
    }
    const slotOp = tuplePerm.indexOf('op') + 1;
    const slotA = tuplePerm.indexOf('a') + 1;
    const slotB = tuplePerm.indexOf('b') + 1;
    const slotNext = tuplePerm.indexOf('next') + 1;

    // Per-build instruction-level PC/Proto rolling keys, constant mutation keys, & lazy string keys
    const opK1 = crypto.randomInt(7, 89);
    const opK2 = crypto.randomInt(11, 97);
    const argK1 = crypto.randomInt(13, 251);
    const argK2 = crypto.randomInt(17, 251);
    const nextK1 = crypto.randomInt(19, 251);

    const cMask1 = crypto.randomInt(31, 997);
    const cMask2 = crypto.randomInt(41, 991);
    const cBias = crypto.randomInt(50000, 350000);

    const strMasterKey = crypto.randomInt(211, 3989);
    const strMult = crypto.randomInt(13, 97) * 4 + 1;
    const strInc = crypto.randomInt(17, 999) * 2 + 1;

    function encryptLazyConstString(val: string, protoIdx: number, constIdx: number): number[] {
      const sBytes = Buffer.from(val, 'utf8');
      const s1 = crypto.randomInt(1, 255);
      const s2 = crypto.randomInt(1, 255);
      let st = (s1 * 131 + s2 + protoIdx * 17 + constIdx * 31 + strMasterKey) % 65536;
      let prev = (s1 + s2) % 256;
      const out: number[] = [s1, s2];
      for (let i = 0; i < sBytes.length; i++) {
        st = (st * strMult + strInc) % 65536;
        const enc = (sBytes[i] + (st % 256) + (i + 1) * 7 + prev) % 256;
        prev = enc;
        out.push(enc);
      }
      return out;
    }

    // Pre-encrypt strings and compute runtime-coupled constHash + NashaVM per-proto salt identically to Lua _vm_decode()
    const magic = crypto.randomInt(100, 240);
    let constHash = 0;
    const protoSalts: number[] = [];
    const protoOpMuls: number[] = [];
    const protoOpInvs: number[] = [];
    const preEncodedConsts: Array<
      Array<
        | { tag: 0 }
        | { tag: 1; val: boolean }
        | { tag: 2; val: number }
        | { tag: 3; bytes: number[] }
        | { tag: 4; str: string }
      >
    > = [];

    for (let pIdx = 0; pIdx < protos.length; pIdx++) {
      const p = protos[pIdx];
      const pi = pIdx + 1;
      const pSalt = crypto.randomInt(17, 991);
      const pOpMul = crypto.randomInt(1, 127) * 2 + 1;
      const pOpInv = modInverse256(pOpMul);
      protoSalts.push(pSalt);
      protoOpMuls.push(pOpMul);
      protoOpInvs.push(pOpInv);
      constHash =
        (constHash * 33 + p.numParams * 7 + (p.isVararg ? 19 : 3) + p.consts.length * 13) % 65536;
      const pConsts: (typeof preEncodedConsts)[number] = [];
      for (let cIdx = 0; cIdx < p.consts.length; cIdx++) {
        const c = p.consts[cIdx];
        const ci = cIdx + 1;
        if (c.kind === 'nil') {
          constHash = (constHash + ci * 3) % 65536;
          pConsts.push({ tag: 0 });
        } else if (c.kind === 'bool') {
          constHash = (constHash + ci * (c.value ? 11 : 5)) % 65536;
          pConsts.push({ tag: 1, val: c.value });
        } else if (c.kind === 'num') {
          if (Number.isInteger(c.value) && Math.abs(c.value) <= 1000000000) {
            constHash = (constHash + ci * 17) % 65536;
            const delta = ((ci * cMask1 + pi * cMask2) % 999983) - cBias;
            pConsts.push({ tag: 2, val: c.value + delta });
          } else {
            constHash = (constHash + ci * 23) % 65536;
            pConsts.push({ tag: 4, str: String(c.value) });
          }
        } else {
          const encBytes = encryptLazyConstString(c.value, pi, ci);
          constHash = (constHash + ci * 29 + encBytes.length * 7) % 65536;
          pConsts.push({ tag: 3, bytes: encBytes });
        }
      }
      constHash = (constHash + p.upvals.length * 31) % 65536;
      constHash = (constHash + pSalt * 11) % 65536;
      constHash = (constHash + pOpInv * 17) % 65536;
      preEncodedConsts.push(pConsts);
    }

    const dynKey = ((constHash * 13 + magic * 7) % 251) + 1;

    // Serialize prototypes with mutated constants, shuffled tuple slots, Byte-Flow PC permutation, NashaVM proto salt, per-proto opcode permutation, and dynKey-coupled instructions
    const writer = new BytecodeWriter();
    writer.u8(magic);
    writer.u32(protos.length);

    let totalSerializedInstructions = 0;

    for (let pIdx = 0; pIdx < protos.length; pIdx++) {
      const p = protos[pIdx];
      const pi = pIdx + 1;
      const pSalt = protoSalts[pIdx];
      const pOpMul = protoOpMuls[pIdx];
      const pOpInv = protoOpInvs[pIdx];
      writer.u32(p.numParams);
      writer.u8(p.isVararg ? 1 : 0);
      const pConsts = preEncodedConsts[pIdx];
      writer.u32(pConsts.length);
      for (const ec of pConsts) {
        writer.u8(ec.tag);
        if (ec.tag === 1) writer.u8(ec.val ? 1 : 0);
        else if (ec.tag === 2) writer.i32(ec.val);
        else if (ec.tag === 4) writer.str(ec.str);
        else if (ec.tag === 3) writer.rawBytes(ec.bytes);
      }
      writer.u32(p.upvals.length);
      for (const u of p.upvals) {
        writer.u8(u.fromUpval ? 1 : 0);
        writer.u32(u.index);
      }
      writer.u32(pSalt + ((pi * 73 + magic * 19) % 1993));
      writer.u8((pOpInv + pi * 37 + magic * 13) % 256);

      if (byteFlowEnabled) {
        const nReal = p.code.length;
        const decoyCount = Math.min(6, Math.max(3, Math.floor(nReal / 3)));
        const codeLen = nReal + decoyCount;

        const physicalIndices: number[] = [];
        for (let slot = 1; slot <= codeLen; slot++) physicalIndices.push(slot);
        for (let i = physicalIndices.length - 1; i > 0; i--) {
          const j = crypto.randomInt(0, i + 1);
          [physicalIndices[i], physicalIndices[j]] = [physicalIndices[j], physicalIndices[i]];
        }

        const oldToNew = new Map<number, number>();
        for (let oldPc = 1; oldPc <= nReal; oldPc++) {
          oldToNew.set(oldPc, physicalIndices[oldPc - 1]);
        }

        const remapPc = (oldTarget: number): number =>
          oldTarget >= 1 && oldTarget <= nReal ? oldToNew.get(oldTarget)! : 0;

        interface ScrambledSlot {
          op: OpName;
          a: number;
          b: number;
          nextPc: number;
        }
        const slots = new Array<ScrambledSlot>(codeLen);

        for (let oldPc = 1; oldPc <= nReal; oldPc++) {
          const orig = p.code[oldPc - 1];
          let a = orig.a;
          let b = orig.b;
          if (isJumpA(orig.op)) {
            a = remapPc(orig.a);
          } else if (orig.op === 'FORCHECK' || orig.op === 'FORADV') {
            b = remapPc(orig.b);
          }
          const nextPc = oldPc < nReal ? oldToNew.get(oldPc + 1)! : 0;
          slots[oldToNew.get(oldPc)! - 1] = { op: orig.op, a, b, nextPc };
        }

        for (let d = 0; d < decoyCount; d++) {
          const physPc = physicalIndices[nReal + d];
          const nextPhantom = physicalIndices[nReal + ((d + 1) % decoyCount)];
          const bogusOp = usedOpsList[crypto.randomInt(0, usedOpsList.length)];
          const mergeTarget =
            nReal > 0 && crypto.randomInt(0, 4) === 0
              ? physicalIndices[crypto.randomInt(0, nReal)]
              : nextPhantom;
          slots[physPc - 1] = {
            op: bogusOp,
            a: crypto.randomInt(1, 16),
            b: crypto.randomInt(0, 8),
            nextPc: mergeTarget,
          };
        }

        const entryPc = oldToNew.get(1)!;
        writer.u32(entryPc);
        writer.u32(codeLen);

        for (let pc1 = 1; pc1 <= codeLen; pc1++) {
          const ins = slots[pc1 - 1];
          const rawOp = opMap[ins.op];
          const permutedOp = (rawOp * pOpMul) % 256;
          const encOp = (permutedOp + pc1 * (opK1 + dynKey) + pi * opK2 + pSalt) % 256;
          const encA = ins.a + ((pc1 * argK1 + pi * 13 + dynKey + pSalt) % 997);
          const encB = ins.b + ((pc1 * argK2 + pi * 29 + dynKey + pSalt) % 997);
          const encNext = ins.nextPc + ((pc1 * nextK1 + pi * 43 + dynKey + pSalt) % 997);
          for (const field of tuplePerm) {
            if (field === 'op') writer.u8(encOp);
            else if (field === 'a') writer.i32(encA);
            else if (field === 'b') writer.i32(encB);
            else writer.i32(encNext);
          }
        }

        totalSerializedInstructions += codeLen;
        ctx.stats.byteFlowShuffledOps += nReal;
        ctx.stats.vmJunkInstructionsInjected += decoyCount;
      } else {
        writer.u32(p.code.length);
        for (let kIdx = 0; kIdx < p.code.length; kIdx++) {
          const ins = p.code[kIdx];
          const pc1 = kIdx + 1;
          const rawOp = opMap[ins.op];
          const permutedOp = (rawOp * pOpMul) % 256;
          const encOp = (permutedOp + pc1 * (opK1 + dynKey) + pi * opK2 + pSalt) % 256;
          const encA = ins.a + ((pc1 * argK1 + pi * 13 + dynKey + pSalt) % 997);
          const encB = ins.b + ((pc1 * argK2 + pi * 29 + dynKey + pSalt) % 997);
          for (const field of tuplePerm) {
            if (field === 'op') writer.u8(encOp);
            else if (field === 'a') writer.i32(encA);
            else writer.i32(encB);
          }
        }
        totalSerializedInstructions += p.code.length;
      }
    }

    const lzEsc = crypto.randomInt(201, 249);
    const seedA = crypto.randomInt(1000, 60000);
    const multA = crypto.randomInt(13, 97) * 4 + 1;
    const incA = crypto.randomInt(17, 999) * 2 + 1;
    const stepA = crypto.randomInt(3, 27);
    const seedB = crypto.randomInt(1000, 60000);
    const multB = crypto.randomInt(13, 97) * 4 + 1;
    const incB = crypto.randomInt(17, 999) * 2 + 1;
    const stepB = crypto.randomInt(3, 27);

    const alphabet85 = buildShuffledRadix85Alphabet();
    const { segA, segB } = writer.appendChecksumCompressAndSplitEncrypt(
      lzEsc,
      seedA,
      multA,
      incA,
      stepA,
      seedB,
      multB,
      incB,
      stepB,
      alphabet85,
    );

    // Build BST opcode dispatch table (including polymorphic clones)
    const opHandlers: Record<OpName, string> = {
      LOADK: `      local v = consts[a]
      if _vm_type(v) == "table" and v[_vm_strTag] ~= nil then
        v = _vm_str(v, protoIdx, a)
      end
      top = top + 1
      stack[top] = v`,
      LOADK_ALT: `      local kv = consts[a]
      if _vm_type(kv) == "table" and kv[_vm_strTag] ~= nil then
        kv = _vm_str(kv, protoIdx, a)
      end
      top = top + 1
      stack[top] = kv`,
      LOADBOOL: `      top = top + 1
      stack[top] = a ~= 0`,
      LOADNIL: `      for i = 1, a do
        top = top + 1
        stack[top] = nil
      end`,
      GETLOCAL: `      top = top + 1
      stack[top] = cells[a][1]`,
      GETLOCAL_ALT: `      local cellRef = cells[a]
      top = top + 1
      stack[top] = cellRef[1]`,
      SETLOCAL: `      cells[a][1] = stack[top]
      top = top - 1`,
      SETLOCAL_ALT: `      local sv = stack[top]
      top = top - 1
      cells[a][1] = sv`,
      NEWCELL: `      cells[a] = { stack[top] }
      top = top - 1`,
      NEWCELL_ALT: `      local nv = stack[top]
      top = top - 1
      cells[a] = { nv }`,
      GETUPVAL: `      top = top + 1
      stack[top] = upvals[a][1]`,
      SETUPVAL: `      upvals[a][1] = stack[top]
      top = top - 1`,
      GETGLOBAL: `      local gk = _vm_str(consts[a], protoIdx, a)
      top = top + 1
      stack[top] = _vm_genv[gk]`,
      GETGLOBAL_ALT: `      top = top + 1
      stack[top] = _vm_genv[_vm_str(consts[a], protoIdx, a)]`,
      SETGLOBAL: `      _vm_genv[_vm_str(consts[a], protoIdx, a)] = stack[top]
      top = top - 1`,
      GETGLOBAL_PROP: `      local gObj = _vm_genv[_vm_str(consts[a], protoIdx, a)]
      top = top + 1
      stack[top] = gObj[_vm_str(consts[b], protoIdx, b)]`,
      NEWTABLE: `      top = top + 1
      stack[top] = {}`,
      GETTABLE: `      local k = stack[top]
      local t = stack[top - 1]
      top = top - 1
      stack[top] = t[k]`,
      SETTABLE: `      local v = stack[top]
      local k = stack[top - 1]
      local t = stack[top - 2]
      top = top - 3
      t[k] = v`,
      INITPROP: `      local v = stack[top]
      top = top - 1
      stack[top][_vm_str(consts[a], protoIdx, a)] = v`,
      INITARRAY: `      local tbl = stack[top - b]
      local arrPos = a
      for j = 1, b do
        local item = stack[top - b + j]
        if j == b and _vm_type(item) == "table" and item[1] == _vm_mr then
          local mn = item[2]
          local mvals = item[3]
          for mi = 1, mn do
            tbl[arrPos] = mvals[mi]
            arrPos = arrPos + 1
          end
        else
          tbl[arrPos] = item
          arrPos = arrPos + 1
        end
      end
      top = top - b`,
      GETPROP: `      stack[top] = stack[top][_vm_str(consts[a], protoIdx, a)]`,
      GETPROP_ALT: `      local pk = _vm_str(consts[a], protoIdx, a)
      stack[top] = stack[top][pk]`,
      SETPROP: `      local v = stack[top]
      local t = stack[top - 1]
      top = top - 2
      t[_vm_str(consts[a], protoIdx, a)] = v`,
      SELF: `      local obj = stack[top]
      stack[top] = obj[_vm_str(consts[a], protoIdx, a)]
      top = top + 1
      stack[top] = obj`,
      ADD: `      local r = stack[top]
      top = top - 1
      stack[top] = stack[top] + r`,
      ADD_ALT: `      local lhs = stack[top - 1]
      local rhs = stack[top]
      top = top - 1
      stack[top] = lhs + rhs`,
      ADDK: `      stack[top] = stack[top] + consts[a]`,
      SUB: `      local r = stack[top]
      top = top - 1
      stack[top] = stack[top] - r`,
      SUB_ALT: `      local lhs = stack[top - 1]
      local rhs = stack[top]
      top = top - 1
      stack[top] = lhs - rhs`,
      SUBK: `      stack[top] = stack[top] - consts[a]`,
      MUL: `      local r = stack[top]
      top = top - 1
      stack[top] = stack[top] * r`,
      DIV: `      local r = stack[top]
      top = top - 1
      stack[top] = stack[top] / r`,
      IDIV: `      local r = stack[top]
      top = top - 1
      stack[top] = _vm_floor(stack[top] / r)`,
      MOD: `      local r = stack[top]
      top = top - 1
      stack[top] = stack[top] % r`,
      POW: `      local r = stack[top]
      top = top - 1
      stack[top] = stack[top] ^ r`,
      CONCAT: `      local r = stack[top]
      top = top - 1
      stack[top] = stack[top] .. r`,
      EQ: `      local r = stack[top]
      top = top - 1
      stack[top] = stack[top] == r`,
      NEQ: `      local r = stack[top]
      top = top - 1
      stack[top] = stack[top] ~= r`,
      LT: `      local r = stack[top]
      top = top - 1
      stack[top] = stack[top] < r`,
      LE: `      local r = stack[top]
      top = top - 1
      stack[top] = stack[top] <= r`,
      UNM: `      stack[top] = -stack[top]`,
      NOT: `      stack[top] = not stack[top]`,
      LEN: `      stack[top] = #stack[top]`,
      TOSTR: `      stack[top] = _vm_tostring(stack[top])`,
      JMP: `      pc = a`,
      JMP_ALT: `      local targetPc = a
      pc = targetPc`,
      JMPF: `      local cond = stack[top]
      top = top - 1
      if not cond then
        pc = a
      end`,
      JMPF_ALT: `      top = top - 1
      if not stack[top + 1] then
        pc = a
      end`,
      JMPF_PEEK: `      if not stack[top] then
        pc = a
      else
        top = top - 1
      end`,
      JMPT_PEEK: `      if stack[top] then
        pc = a
      else
        top = top - 1
      end`,
      CALL: `      local args = {}
      local argC = 0
      local baseTop = top - a
      for j = 1, a do
        local item = stack[baseTop + j]
        if j == a and _vm_type(item) == "table" and item[1] == _vm_mr then
          local mn = item[2]
          local mvals = item[3]
          for mi = 1, mn do
            argC = argC + 1
            args[argC] = mvals[mi]
          end
        else
          argC = argC + 1
          args[argC] = item
        end
      end
      local fn = stack[baseTop]
      top = baseTop - 1
      local rn, rvals = _vm_collect(fn(_vm_unpack(args, 1, argC)))
      if b == 1 then
        top = top + 1
        stack[top] = rvals[1]
      elseif b > 1 then
        for k = 1, b do
          top = top + 1
          stack[top] = rvals[k]
        end
      elseif b == -1 then
        top = top + 1
        stack[top] = { _vm_mr, rn, rvals }
      end`,
      CALL_ALT: `      local cArgs = {}
      local cLen = 0
      local bTop = top - a
      for j = 1, a do
        local elem = stack[bTop + j]
        if j == a and _vm_type(elem) == "table" and elem[1] == _vm_mr then
          local mn = elem[2]
          local mvals = elem[3]
          for mi = 1, mn do
            cLen = cLen + 1
            cArgs[cLen] = mvals[mi]
          end
        else
          cLen = cLen + 1
          cArgs[cLen] = elem
        end
      end
      local callee = stack[bTop]
      top = bTop - 1
      local retN, retVals = _vm_collect(callee(_vm_unpack(cArgs, 1, cLen)))
      if b == 1 then
        top = top + 1
        stack[top] = retVals[1]
      elseif b > 1 then
        for k = 1, b do
          top = top + 1
          stack[top] = retVals[k]
        end
      elseif b == -1 then
        top = top + 1
        stack[top] = { _vm_mr, retN, retVals }
      end`,
      VARARG: `      if a == 1 then
        top = top + 1
        stack[top] = varargs[1]
      elseif a > 1 then
        for k = 1, a do
          top = top + 1
          stack[top] = varargs[k]
        end
      elseif a == -1 then
        top = top + 1
        stack[top] = { _vm_mr, varargN, varargs }
      end`,
      CLOSURE: `      local childProto = _vm_protos[a]
      local uDesc = childProto.upvals
      local cap = {}
      for ui = 1, #uDesc do
        local desc = uDesc[ui]
        if desc[1] then
          cap[ui] = upvals[desc[2]]
        else
          cap[ui] = cells[desc[2]]
        end
      end
      top = top + 1
      stack[top] = function(...)
        return _vm_exec(a, cap, ...)
      end`,
      RETURN: `      if a == 0 then
        return
      end
      local rOut = {}
      local rCount = 0
      local baseTop = top - a
      for j = 1, a do
        local item = stack[baseTop + j]
        if j == a and _vm_type(item) == "table" and item[1] == _vm_mr then
          local mn = item[2]
          local mvals = item[3]
          for mi = 1, mn do
            rCount = rCount + 1
            rOut[rCount] = mvals[mi]
          end
        else
          rCount = rCount + 1
          rOut[rCount] = item
        end
      end
      return _vm_unpack(rOut, 1, rCount)`,
      RETURN_ALT: `      if a == 0 then
        return
      end
      local outV = {}
      local outN = 0
      local baseT = top - a
      for j = 1, a do
        local it = stack[baseT + j]
        if j == a and _vm_type(it) == "table" and it[1] == _vm_mr then
          local mn = it[2]
          local mv = it[3]
          for mi = 1, mn do
            outN = outN + 1
            outV[outN] = mv[mi]
          end
        else
          outN = outN + 1
          outV[outN] = it
        end
      end
      return _vm_unpack(outV, 1, outN)`,
      FORPREP: `      local stepVal = _vm_tonumber(stack[top])
      local limVal = _vm_tonumber(stack[top - 1])
      local initVal = _vm_tonumber(stack[top - 2])
      top = top - 3
      if not initVal or not limVal or not stepVal then
        _vm_error("invalid 'for' bounds")
      end
      cells[a] = { initVal }
      cells[a + 1] = { limVal }
      cells[a + 2] = { stepVal }`,
      FORCHECK: `      local cur = cells[a][1]
      local lim = cells[a + 1][1]
      local stp = cells[a + 2][1]
      if (stp >= 0 and cur <= lim) or (stp < 0 and cur >= lim) then
        top = top + 1
        stack[top] = cur
      else
        pc = b
      end`,
      FORADV: `      cells[a][1] = cells[a][1] + cells[a + 2][1]
      pc = b`,
      TFOR_CALL: `      local _, rvals = _vm_collect(cells[a][1](cells[a + 1][1], cells[a + 2][1]))
      local first = rvals[1]
      if first == nil then
        top = top + 1
        stack[top] = false
      else
        cells[a + 2][1] = first
        for k = 1, b do
          top = top + 1
          stack[top] = rvals[k]
        end
        top = top + 1
        stack[top] = true
      end`,
      LOCAL_ADDK: `      top = top + 1
      stack[top] = cells[a][1] + consts[b]`,
      LOCAL_SUBK: `      top = top + 1
      stack[top] = cells[a][1] - consts[b]`,
      LOCAL_GETPROP: `      top = top + 1
      stack[top] = cells[a][1][_vm_str(consts[b], protoIdx, b)]`,
      MOV_LOCAL: `      cells[b][1] = cells[a][1]`,
      SET_GETLOCAL: `      cells[a][1] = stack[top]
      stack[top] = cells[b][1]`,
      LOADK_SETLOCAL: `      local lv = consts[a]
      if _vm_type(lv) == "table" and lv[_vm_strTag] ~= nil then
        lv = _vm_str(lv, protoIdx, a)
      end
      cells[b][1] = lv`,
      GETLOCAL2: `      stack[top + 1] = cells[a][1]
      stack[top + 2] = cells[b][1]
      top = top + 2`,
      GETLOCAL_RETURN1: `      return cells[a][1]`,
      LOADK_RETURN1: `      local rv = consts[a]
      if _vm_type(rv) == "table" and rv[_vm_strTag] ~= nil then
        rv = _vm_str(rv, protoIdx, a)
      end
      return rv`,
      ADD_SETLOCAL: `      cells[a][1] = stack[top - 1] + stack[top]
      top = top - 2`,
      SUB_SETLOCAL: `      cells[a][1] = stack[top - 1] - stack[top]
      top = top - 2`,
    };

    const decoyBodies = [
      `      local dk1 = (a * 3 + b) % 97\n      top = top + 1\n      stack[top] = dk1`,
      `      local dk2 = stack[top]\n      stack[top] = (dk2 or 0) + 1`,
      `      cells[a] = { b + protoIdx }`,
      `      pc = pc + (a * 0)`,
      `      top = top - (b * 0)`,
      `      local tmpV = consts[1]\n      if tmpV == _vm_mr then top = top + 1 end`,
    ];

    const sortedEntries: DispatchEntry[] = [
      ...usedOpsList.map((name) => ({
        id: opMap[name],
        body: opHandlers[name],
      })),
      ...decoyOpcodes.map((dId, idx) => ({
        id: dId,
        body: decoyBodies[idx % decoyBodies.length],
      })),
    ].sort((x, y) => x.id - y.id);

    const dispatchTreeLua = buildBstDispatch(sortedEntries, '    ');
    const tupleReadExpr = tuplePerm
      .map((field) => (field === 'op' ? 'rdU8()' : 'rdI32()'))
      .join(', ');

    const decodeCodeBlock = byteFlowEnabled
      ? `    local pSalt = rdU32() - ((pi * 73 + hdrMagic * 19) % 1993)
    constHash = (constHash + pSalt * 11) % 65536
    local pOpInv = (rdU8() - pi * 37 - hdrMagic * 13) % 256
    constHash = (constHash + pOpInv * 17) % 65536
    local entryPc = rdU32()
    local codeLen = rdU32()
    local code = {}
    for ki = 1, codeLen do
      code[ki] = { ${tupleReadExpr} }
    end
    protos[pi] = {
      numParams = numParams,
      isVararg = isVararg,
      consts = consts,
      upvals = upvals,
      salt = pSalt,
      opInv = pOpInv,
      entryPc = entryPc,
      code = code,
    }`
      : `    local pSalt = rdU32() - ((pi * 73 + hdrMagic * 19) % 1993)
    constHash = (constHash + pSalt * 11) % 65536
    local pOpInv = (rdU8() - pi * 37 - hdrMagic * 13) % 256
    constHash = (constHash + pOpInv * 17) % 65536
    local codeLen = rdU32()
    local code = {}
    for ki = 1, codeLen do
      code[ki] = { ${tupleReadExpr} }
    end
    protos[pi] = {
      numParams = numParams,
      isVararg = isVararg,
      consts = consts,
      upvals = upvals,
      salt = pSalt,
      opInv = pOpInv,
      code = code,
    }`;

    const execLoopBlock = byteFlowEnabled
      ? `  local pSalt = proto.salt
  local opInv = proto.opInv
  local opK = ${opK1} + _vm_dk
  local opBase = protoIdx * ${opK2} + pSalt
  local aBase = protoIdx * 13 + _vm_dk + pSalt
  local bBase = protoIdx * 29 + _vm_dk + pSalt
  local nBase = protoIdx * 43 + _vm_dk + pSalt
  local pc = proto.entryPc
  while pc ~= 0 do
    local fetchPc = pc
    local ins = code[fetchPc]
    pc = ins[${slotNext}] - ((fetchPc * ${nextK1} + nBase) % 997)
    local op = (((ins[${slotOp}] - fetchPc * opK - opBase) % 256) * opInv) % 256
    local a = ins[${slotA}] - ((fetchPc * ${argK1} + aBase) % 997)
    local b = ins[${slotB}] - ((fetchPc * ${argK2} + bBase) % 997)
${dispatchTreeLua}
  end`
      : `  local pSalt = proto.salt
  local opInv = proto.opInv
  local opK = ${opK1} + _vm_dk
  local opBase = protoIdx * ${opK2} + pSalt
  local aBase = protoIdx * 13 + _vm_dk + pSalt
  local bBase = protoIdx * 29 + _vm_dk + pSalt
  local pc = 1
  local codeLen = #code
  while pc <= codeLen do
    local fetchPc = pc
    local ins = code[fetchPc]
    pc = fetchPc + 1
    local op = (((ins[${slotOp}] - fetchPc * opK - opBase) % 256) * opInv) % 256
    local a = ins[${slotA}] - ((fetchPc * ${argK1} + aBase) % 997)
    local b = ins[${slotB}] - ((fetchPc * ${argK2} + bBase) % 997)
${dispatchTreeLua}
  end`;

    const vmSource = `
local _vm_b85 = "__ZL_VM_B85__"
local _vm_segA = "__ZL_VM_SEG_A__"
local _vm_segB = "__ZL_VM_SEG_B__"
local _vm_unpack = unpack or table.unpack
local _vm_select = select
local _vm_tonumber = tonumber
local _vm_tostring = tostring
local _vm_floor = math.floor
local _vm_byte = string.byte
local _vm_char = string.char
local _vm_sub = string.sub
local _vm_concat = table.concat
local _vm_error = error
local _vm_type = type
local _vm_genv = (_vm_type(getfenv) == "function" and getfenv(0)) or _G
local _vm_mr = {}
local _vm_strTag = {}
local _vm_strCache = {}

local function _vm_str(entry, pIdx, cIdx)
  local hit = entry[_vm_strCache]
  if hit ~= nil then
    return hit
  end
  local raw = entry[_vm_strTag]
  local s1, s2 = _vm_byte(raw, 1, 2)
  local st = (s1 * 131 + s2 + pIdx * 17 + cIdx * 31 + ${strMasterKey}) % 65536
  local prev = (s1 + s2) % 256
  local buf = {}
  local n = #raw
  for pos = 3, n do
    st = (st * ${strMult} + ${strInc}) % 65536
    local k = pos - 2
    local cur = _vm_byte(raw, pos)
    buf[k] = _vm_char((cur - (st % 256) - k * 7 - prev) % 256)
    prev = cur
  end
  local res = _vm_concat(buf)
  entry[_vm_strCache] = res
  return res
end

local function _vm_decode()
  local _vm_r85 = {}
  local _vm_alph = _vm_b85
  for i = 1, 85 do
    _vm_r85[_vm_byte(_vm_alph, i)] = i - 1
  end
  local cBytes = {}
  local function decR85(s, seed, mult, inc, step, outOffset)
    local slen = #s
    local st = seed
    local idx = 0
    local i = 1
    while i <= slen do
      local take = slen - i + 1
      if take > 5 then
        take = 5
      end
      local chunkBytes = take - 1
      local v = 0
      local mul = 1
      for j = 0, take - 1 do
        local digit = _vm_r85[_vm_byte(s, i + j)]
        if digit == nil then
          _vm_error("ZeroLua VM integrity mismatch")
        end
        v = v + digit * mul
        mul = mul * 85
      end
      i = i + take
      local div = 1
      if chunkBytes == 4 then
        div = 16777216
      elseif chunkBytes == 3 then
        div = 65536
      elseif chunkBytes == 2 then
        div = 256
      end
      for k = 1, chunkBytes do
        local origByte = _vm_floor(v / div) % 256
        div = div / 256
        idx = idx + 1
        st = (st * mult + inc) % 65536
        cBytes[idx * 2 - outOffset] = (origByte - (st % 256) - idx * step) % 256
      end
    end
    return idx
  end
  local nA = decR85(_vm_segA, ${seedA}, ${multA}, ${incA}, ${stepA}, 1)
  local nB = decR85(_vm_segB, ${seedB}, ${multB}, ${incB}, ${stepB}, 0)
  local cLen = nA + nB
  local bytes = {}
  local n = 0
  local ci = 1
  while ci <= cLen do
    local b = cBytes[ci]
    ci = ci + 1
    if b == ${lzEsc} then
      local tag = cBytes[ci]
      ci = ci + 1
      if tag == 0 then
        n = n + 1
        bytes[n] = ${lzEsc}
      else
        local dist = cBytes[ci]
        ci = ci + 1
        local base = n - dist
        for k = 1, tag do
          n = n + 1
          bytes[n] = bytes[base + k]
        end
      end
    else
      n = n + 1
      bytes[n] = b
    end
  end
  if n < 5 then
    _vm_error("ZeroLua VM integrity mismatch")
  end
  local acc = 0
  local h24 = 17
  local bodyLen = n - 4
  for i = 1, bodyLen do
    local bv = bytes[i]
    acc = (acc + bv * (((i - 1) % 13) + 1)) % 256
    h24 = (h24 * 131 + bv + 17) % 16777213
  end
  local expH24 = bytes[n - 2] * 65536 + bytes[n - 1] * 256 + bytes[n]
  if acc ~= bytes[n - 3] or h24 ~= expH24 then
    _vm_error("ZeroLua VM integrity mismatch")
  end
  local cursor = 1
  local function rdU8()
    local v = bytes[cursor]
    cursor = cursor + 1
    return v
  end
  local function rdU32()
    local b1, b2, b3, b4 = bytes[cursor], bytes[cursor + 1], bytes[cursor + 2], bytes[cursor + 3]
    cursor = cursor + 4
    return b1 * 16777216 + b2 * 65536 + b3 * 256 + b4
  end
  local function rdI32()
    return rdU32() - 2147483648
  end
  local function rdStr()
    local len = rdU32()
    local s = _vm_sub(_vm_alph, 1, 0)
    if len > 0 then
      local buf = {}
      for k = 1, len do
        buf[k] = _vm_char(bytes[cursor])
        cursor = cursor + 1
      end
      s = _vm_concat(buf)
    end
    return s
  end
  local hdrMagic = rdU8()
  if hdrMagic ~= ${magic} then
    _vm_error("ZeroLua VM header error")
  end
  local pCount = rdU32()
  local protos = {}
  local constHash = 0
  for pi = 1, pCount do
    local numParams = rdU32()
    local isVararg = rdU8() == 1
    local cCount = rdU32()
    constHash = (constHash * 33 + numParams * 7 + (isVararg and 19 or 3) + cCount * 13) % 65536
    local consts = {}
    for cIdx = 1, cCount do
      local tag = rdU8()
      if tag == 0 then
        constHash = (constHash + cIdx * 3) % 65536
        consts[cIdx] = nil
      elseif tag == 1 then
        local bv = rdU8() == 1
        constHash = (constHash + cIdx * (bv and 11 or 5)) % 65536
        consts[cIdx] = bv
      elseif tag == 2 then
        constHash = (constHash + cIdx * 17) % 65536
        consts[cIdx] = rdI32() - (((cIdx * ${cMask1} + pi * ${cMask2}) % 999983) - ${cBias})
      elseif tag == 4 then
        constHash = (constHash + cIdx * 23) % 65536
        consts[cIdx] = _vm_tonumber(rdStr())
      else
        local encS = rdStr()
        constHash = (constHash + cIdx * 29 + #encS * 7) % 65536
        consts[cIdx] = { [_vm_strTag] = encS }
      end
    end
    local uCount = rdU32()
    constHash = (constHash + uCount * 31) % 65536
    local upvals = {}
    for ui = 1, uCount do
      upvals[ui] = { rdU8() == 1, rdU32() }
    end
${decodeCodeBlock}
  end
  local dk = ((constHash * 13 + hdrMagic * 7) % 251) + 1
  return protos, dk
end

local _vm_protos, _vm_dk = _vm_decode()

local function _vm_collect(...)
  return _vm_select("#", ...), { ... }
end

local function _vm_exec(protoIdx, upvals, ...)
  local proto = _vm_protos[protoIdx]
  local consts = proto.consts
  local code = proto.code
  local cells = {}
  local nParams = proto.numParams
  local varargs = {}
  local varargN = 0
  if nParams > 0 or proto.isVararg then
    local argN = _vm_select("#", ...)
    local argList = { ... }
    for i = 1, nParams do
      cells[i] = { argList[i] }
    end
    if proto.isVararg and argN > nParams then
      varargN = argN - nParams
      for i = 1, varargN do
        varargs[i] = argList[nParams + i]
      end
    end
  end
  local stack = {}
  local top = 0
${execLoopBlock}
end

return _vm_exec(1, {}, ...)
`;

    const parsedVm = parseSource(vmSource, ctx.target);
    if (parsedVm.diagnostics.some((d) => d.severity === 'error')) {
      return {
        ast,
        applied: false,
        diagnostics: parsedVm.diagnostics,
      };
    }

    const b85Node: StringLiteral = {
      type: 'StringLiteral',
      value: alphabet85,
      raw: JSON.stringify(alphabet85),
      quoteStyle: 'double',
    };
    const segANode: StringLiteral = {
      type: 'StringLiteral',
      value: segA,
      raw: `[=[${segA}]=]`,
      quoteStyle: 'long',
      skipConstantPool: true,
    };
    const segBNode: StringLiteral = {
      type: 'StringLiteral',
      value: segB,
      raw: `[=[${segB}]=]`,
      quoteStyle: 'long',
      skipConstantPool: true,
    };

    const vmStmts = parsedVm.ast.body.map((s) => {
      if (s.type === 'LocalStatement' && s.variables[0]?.name === '_vm_b85') {
        return { ...s, init: [b85Node] } satisfies LocalStatement;
      }
      if (s.type === 'LocalStatement' && s.variables[0]?.name === '_vm_segA') {
        return { ...s, init: [segANode] } satisfies LocalStatement;
      }
      if (s.type === 'LocalStatement' && s.variables[0]?.name === '_vm_segB') {
        return { ...s, init: [segBNode] } satisfies LocalStatement;
      }
      return s;
    });

    ctx.stats.vmVirtualizedChunks += 1;
    ctx.stats.vmInstructionsEmitted += totalSerializedInstructions;
    ctx.stats.vmPermutedOpcodes += totalSerializedInstructions;

    return {
      ast: {
        ...ast,
        body: [...typeAliases, ...vmStmts],
      },
      applied: true,
      diagnostics: [],
    };
  },
};
