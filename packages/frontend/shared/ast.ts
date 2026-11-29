import type { LanguageTarget, SourceSpan } from '../../core/types.ts';

export interface BaseNode {
  type: string;
  span?: SourceSpan;
}

export interface CommentNode extends BaseNode {
  type: 'Comment';
  value: string;
  isLong: boolean;
}

export interface Chunk extends BaseNode {
  type: 'Chunk';
  target: LanguageTarget;
  body: Statement[];
  comments: CommentNode[];
}

export type Statement =
  | LocalStatement
  | AssignmentStatement
  | CompoundAssignmentStatement
  | CallStatement
  | FunctionDeclaration
  | ReturnStatement
  | BreakStatement
  | ContinueStatement
  | DoStatement
  | WhileStatement
  | RepeatStatement
  | IfStatement
  | NumericForStatement
  | GenericForStatement
  | TypeAliasStatement
  | EmptyStatement;

export type Expression =
  | Identifier
  | NumericLiteral
  | StringLiteral
  | InterpolatedStringLiteral
  | BooleanLiteral
  | NilLiteral
  | VarargLiteral
  | FunctionExpression
  | TableConstructorExpression
  | BinaryExpression
  | UnaryExpression
  | MemberExpression
  | IndexExpression
  | CallExpression
  | MethodCallExpression
  | IfExpression
  | TypeAssertionExpression
  | ParenthesizedExpression;

export interface TypeAnnotationNode extends BaseNode {
  type: 'TypeAnnotation';
  raw: string;
}

export interface Identifier extends BaseNode {
  type: 'Identifier';
  name: string;
  typeAnnotation?: TypeAnnotationNode;
  isLocalRef?: boolean;
  symbolId?: number;
}

export interface NumericLiteral extends BaseNode {
  type: 'NumericLiteral';
  value: number;
  raw: string;
}

export interface StringLiteral extends BaseNode {
  type: 'StringLiteral';
  value: string;
  raw: string;
  quoteStyle: 'single' | 'double' | 'long';
  isByteEncoded?: boolean;
  skipConstantPool?: boolean;
}

export interface InterpolatedStringPart {
  kind: 'text' | 'expr';
  text?: string;
  expression?: Expression;
}

export interface InterpolatedStringLiteral extends BaseNode {
  type: 'InterpolatedStringLiteral';
  parts: InterpolatedStringPart[];
}

export interface BooleanLiteral extends BaseNode {
  type: 'BooleanLiteral';
  value: boolean;
}

export interface NilLiteral extends BaseNode {
  type: 'NilLiteral';
}

export interface VarargLiteral extends BaseNode {
  type: 'VarargLiteral';
  typeAnnotation?: TypeAnnotationNode;
}

export interface LocalStatement extends BaseNode {
  type: 'LocalStatement';
  variables: Identifier[];
  init: Expression[];
}

export interface AssignmentStatement extends BaseNode {
  type: 'AssignmentStatement';
  variables: Expression[];
  init: Expression[];
}

export type CompoundOperator = '+=' | '-=' | '*=' | '/=' | '//=' | '%=' | '^=' | '..=';

export interface CompoundAssignmentStatement extends BaseNode {
  type: 'CompoundAssignmentStatement';
  operator: CompoundOperator;
  variable: Expression;
  value: Expression;
}

export interface CallStatement extends BaseNode {
  type: 'CallStatement';
  expression: CallExpression | MethodCallExpression;
}

export interface FunctionDeclaration extends BaseNode {
  type: 'FunctionDeclaration';
  identifier: Identifier | MemberExpression | null;
  isLocal: boolean;
  isMethod: boolean;
  generics?: string;
  attributes?: string[];
  parameters: Array<Identifier | VarargLiteral>;
  returnType?: TypeAnnotationNode;
  body: Statement[];
}

export interface FunctionExpression extends BaseNode {
  type: 'FunctionExpression';
  generics?: string;
  attributes?: string[];
  parameters: Array<Identifier | VarargLiteral>;
  returnType?: TypeAnnotationNode;
  body: Statement[];
}

export interface ReturnStatement extends BaseNode {
  type: 'ReturnStatement';
  arguments: Expression[];
}

export interface BreakStatement extends BaseNode {
  type: 'BreakStatement';
}

export interface ContinueStatement extends BaseNode {
  type: 'ContinueStatement';
}

export interface DoStatement extends BaseNode {
  type: 'DoStatement';
  body: Statement[];
}

export interface WhileStatement extends BaseNode {
  type: 'WhileStatement';
  condition: Expression;
  body: Statement[];
}

export interface RepeatStatement extends BaseNode {
  type: 'RepeatStatement';
  body: Statement[];
  condition: Expression;
}

export interface IfClause extends BaseNode {
  type: 'IfClause' | 'ElseifClause' | 'ElseClause';
  condition?: Expression;
  body: Statement[];
}

export interface IfStatement extends BaseNode {
  type: 'IfStatement';
  clauses: IfClause[];
}

export interface NumericForStatement extends BaseNode {
  type: 'NumericForStatement';
  variable: Identifier;
  start: Expression;
  end: Expression;
  step?: Expression;
  body: Statement[];
}

export interface GenericForStatement extends BaseNode {
  type: 'GenericForStatement';
  variables: Identifier[];
  iterators: Expression[];
  body: Statement[];
}

export interface TypeAliasStatement extends BaseNode {
  type: 'TypeAliasStatement';
  exported: boolean;
  name: string;
  generics?: string;
  definition: string;
}

export interface EmptyStatement extends BaseNode {
  type: 'EmptyStatement';
}

export interface TableKeyField extends BaseNode {
  type: 'TableKey';
  key: Expression;
  value: Expression;
}

export interface TableKeyStringField extends BaseNode {
  type: 'TableKeyString';
  key: Identifier;
  value: Expression;
}

export interface TableValueField extends BaseNode {
  type: 'TableValue';
  value: Expression;
}

export type TableField = TableKeyField | TableKeyStringField | TableValueField;

export interface TableConstructorExpression extends BaseNode {
  type: 'TableConstructorExpression';
  fields: TableField[];
}

export interface BinaryExpression extends BaseNode {
  type: 'BinaryExpression';
  operator: string;
  left: Expression;
  right: Expression;
}

export interface UnaryExpression extends BaseNode {
  type: 'UnaryExpression';
  operator: 'not' | '-' | '#';
  argument: Expression;
}

export interface MemberExpression extends BaseNode {
  type: 'MemberExpression';
  base: Expression;
  indexer: '.' | ':';
  identifier: Identifier;
}

export interface IndexExpression extends BaseNode {
  type: 'IndexExpression';
  base: Expression;
  index: Expression;
}

export interface CallExpression extends BaseNode {
  type: 'CallExpression';
  base: Expression;
  arguments: Expression[];
}

export interface MethodCallExpression extends BaseNode {
  type: 'MethodCallExpression';
  base: Expression;
  method: Identifier;
  arguments: Expression[];
}

export interface IfExpression extends BaseNode {
  type: 'IfExpression';
  clauses: Array<{
    condition?: Expression;
    value: Expression;
  }>;
}

export interface TypeAssertionExpression extends BaseNode {
  type: 'TypeAssertionExpression';
  expression: Expression;
  typeAnnotation: TypeAnnotationNode;
}

export interface ParenthesizedExpression extends BaseNode {
  type: 'ParenthesizedExpression';
  expression: Expression;
}
