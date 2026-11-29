export type LanguageTarget = 'lua51' | 'luau';

export type PresetName =
  | 'none'
  | 'weak'
  | 'medium'
  | 'strong'
  | 'ultra'
  | 'basic'
  | 'balanced'
  | 'zartha'
  | 'fusion'
  | 'luraph'
  | 'custom';

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export interface SourcePosition {
  line: number;
  column: number;
  offset: number;
}

export interface SourceSpan {
  start: SourcePosition;
  end: SourcePosition;
}

export interface Diagnostic {
  severity: DiagnosticSeverity;
  code: string;
  message: string;
  line: number;
  column: number;
  target?: LanguageTarget;
  source?: string;
}

export interface TransformSwitches {
  minify: boolean;
  identifierRenaming: boolean;
  formatting: boolean;
  constantFolding: boolean;
  stringEscaping: boolean;
  splitStrings: boolean;
  constantArray: boolean;
  numberObfuscation: boolean;
  proxifyLocals: boolean;
  controlFlowFlattening: boolean;
  wrapInFunction: boolean;
  envProxy: boolean;
  deadCode: boolean;
  vmVirtualize: boolean;
  byteFlow: boolean;
  superoperators: boolean;
  antiTamper: boolean;
}

export interface FormattingOptions {
  indentSize: number;
  useTabs: boolean;
  preserveComments: boolean;
  semicolons: 'preserve' | 'minimal' | 'always';
  lineWidth: number;
}

export interface IdentifierRenamingOptions {
  prefix: string;
  style: 'compact' | 'mangled';
  preserveGlobals: boolean;
  preserveExports: boolean;
  reservedNames: string[];
}

export interface ValidationOptions {
  enabled: boolean;
  strict: boolean;
  roundTripCheck: boolean;
}

export interface ZeroLuaConfig {
  target: LanguageTarget;
  preset: PresetName;
  transforms: TransformSwitches;
  formatting: FormattingOptions;
  renaming: IdentifierRenamingOptions;
  validation: ValidationOptions;
  useLuaBridge?: boolean;
}

export interface ZeroLuaConfigInput {
  target?: LanguageTarget;
  preset?: PresetName;
  transforms?: Partial<TransformSwitches>;
  formatting?: Partial<FormattingOptions>;
  renaming?: Partial<IdentifierRenamingOptions>;
  validation?: Partial<ValidationOptions>;
  useLuaBridge?: boolean;
}

export interface TransformMetrics {
  inputBytes: number;
  outputBytes: number;
  sizeDeltaBytes: number;
  sizeDeltaPercent: number;
  durationMs: number;
  passesApplied: string[];
  renamedIdentifiers: number;
  foldedConstants: number;
  pooledConstants: number;
  obfuscatedNumbers: number;
  proxifiedLocals: number;
  flattenedBlocks: number;
  proxifiedGlobals: number;
  deadBranchesInserted: number;
  vmVirtualizedChunks: number;
  vmInstructionsEmitted: number;
  byteFlowShuffledOps: number;
  superoperatorsFused: number;
  vmPermutedOpcodes: number;
  vmJunkInstructionsInjected: number;
  antiTamperGuards: number;
  luaVmExecuted: boolean;
}

export interface TransformResult {
  ok: boolean;
  target: LanguageTarget;
  preset: PresetName;
  output: string;
  diagnostics: Diagnostic[];
  metrics: TransformMetrics;
  astSummary?: {
    statementCount: number;
    localDeclarations: number;
    functionDeclarations: number;
    typeDeclarations: number;
  };
}

export interface ValidationResult {
  ok: boolean;
  target: LanguageTarget;
  diagnostics: Diagnostic[];
  astSummary?: {
    statementCount: number;
    localDeclarations: number;
    functionDeclarations: number;
    typeDeclarations: number;
  };
  wasmSyntaxChecked: boolean;
}

export interface HybridEnvelopeV1 {
  schemaVersion: '1.0';
  operation: 'transform' | 'validate' | 'probe';
  target: LanguageTarget;
  source: string;
  options: {
    minify: boolean;
    stringEscaping: boolean;
    preserveComments: boolean;
  };
}

export interface HybridResponseV1 {
  schemaVersion: '1.0';
  ok: boolean;
  output?: string;
  diagnostics: Array<{
    severity: DiagnosticSeverity;
    code: string;
    message: string;
    line: number;
    column: number;
  }>;
  luaVersion?: string;
  durationMs?: number;
}

export interface EngineStatus {
  service: string;
  version: string;
  status: 'operational' | 'degraded';
  uptimeSeconds: number;
  targets: LanguageTarget[];
  wasmVm: {
    ready: boolean;
    runtime: string;
    luaVersion: string;
    error?: string;
  };
  registeredTransforms: Array<{
    id: string;
    name: string;
    priority: 'P0' | 'P1' | 'P2';
    supportedTargets: LanguageTarget[];
    description: string;
  }>;
  presets: PresetName[];
  authRequired: boolean;
  endpoints: Array<{
    method: 'GET' | 'POST';
    path: string;
    auth: boolean;
    description: string;
  }>;
}
