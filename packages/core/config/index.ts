import { createDiagnostic } from '../diagnostics/index.ts';
import type {
  Diagnostic,
  FormattingOptions,
  IdentifierRenamingOptions,
  LanguageTarget,
  PresetName,
  TransformSwitches,
  ValidationOptions,
  ZeroLuaConfig,
  ZeroLuaConfigInput,
} from '../types.ts';

export interface PresetDefinition {
  name: Exclude<PresetName, 'custom'>;
  label: string;
  description: string;
  transforms: TransformSwitches;
  renaming?: Partial<IdentifierRenamingOptions>;
  formatting: Partial<FormattingOptions>;
}

export const PRESET_DEFINITIONS: Record<Exclude<PresetName, 'custom'>, PresetDefinition> = {
  none: {
    name: 'none',
    label: 'None (Pass-through)',
    description: 'Validates syntax and AST structure without altering code formatting or identifiers.',
    transforms: {
      minify: false,
      identifierRenaming: false,
      formatting: false,
      constantFolding: false,
      stringEscaping: false,
      splitStrings: false,
      constantArray: false,
      numberObfuscation: false,
      proxifyLocals: false,
      controlFlowFlattening: false,
      wrapInFunction: false,
      envProxy: false,
      deadCode: false,
      vmVirtualize: false,
      byteFlow: false,
      superoperators: false,
      antiTamper: false,
    },
    renaming: { style: 'compact' },
    formatting: {
      indentSize: 2,
      useTabs: false,
      preserveComments: true,
      semicolons: 'preserve',
      lineWidth: 100,
    },
  },
  weak: {
    name: 'weak',
    label: 'Weak (Clean & Minify)',
    description: 'Light protection: formatting normalization, safe whitespace/comment minification, and basic identifier compaction.',
    transforms: {
      minify: true,
      identifierRenaming: true,
      formatting: true,
      constantFolding: false,
      stringEscaping: false,
      splitStrings: false,
      constantArray: false,
      numberObfuscation: false,
      proxifyLocals: false,
      controlFlowFlattening: false,
      wrapInFunction: false,
      envProxy: false,
      deadCode: false,
      vmVirtualize: false,
      byteFlow: false,
      superoperators: false,
      antiTamper: false,
    },
    renaming: { style: 'compact' },
    formatting: {
      indentSize: 2,
      useTabs: false,
      preserveComments: false,
      semicolons: 'minimal',
      lineWidth: 120,
    },
  },
  medium: {
    name: 'medium',
    label: 'Medium (Rename + Split Strings + Number Obf + CFF)',
    description: 'Balanced protection: local identifier mangling, split strings, number obfuscation, jump-state control-flow flattening, and minification.',
    transforms: {
      minify: true,
      identifierRenaming: true,
      formatting: true,
      constantFolding: false,
      stringEscaping: true,
      splitStrings: true,
      constantArray: true,
      numberObfuscation: true,
      proxifyLocals: false,
      controlFlowFlattening: true,
      wrapInFunction: false,
      envProxy: false,
      deadCode: false,
      vmVirtualize: false,
      byteFlow: false,
      superoperators: false,
      antiTamper: false,
    },
    renaming: { style: 'mangled' },
    formatting: {
      indentSize: 2,
      useTabs: false,
      preserveComments: false,
      semicolons: 'minimal',
      lineWidth: 120,
    },
  },
  basic: {
    name: 'basic',
    label: 'Basic (Clean & Minify)',
    description: 'Applies formatting normalization and safe whitespace/comment minification.',
    transforms: {
      minify: true,
      identifierRenaming: false,
      formatting: true,
      constantFolding: false,
      stringEscaping: false,
      splitStrings: false,
      constantArray: false,
      numberObfuscation: false,
      proxifyLocals: false,
      controlFlowFlattening: false,
      wrapInFunction: false,
      envProxy: false,
      deadCode: false,
      vmVirtualize: false,
      byteFlow: false,
      superoperators: false,
      antiTamper: false,
    },
    renaming: { style: 'compact' },
    formatting: {
      indentSize: 2,
      useTabs: false,
      preserveComments: false,
      semicolons: 'minimal',
      lineWidth: 120,
    },
  },
  balanced: {
    name: 'balanced',
    label: 'Balanced (Rename + Fold + Minify)',
    description: 'Combines safe local identifier renaming, constant folding, and minification.',
    transforms: {
      minify: true,
      identifierRenaming: true,
      formatting: true,
      constantFolding: true,
      stringEscaping: false,
      splitStrings: false,
      constantArray: false,
      numberObfuscation: false,
      proxifyLocals: false,
      controlFlowFlattening: false,
      wrapInFunction: false,
      envProxy: false,
      deadCode: false,
      vmVirtualize: false,
      byteFlow: false,
      superoperators: false,
      antiTamper: false,
    },
    renaming: { style: 'compact' },
    formatting: {
      indentSize: 2,
      useTabs: false,
      preserveComments: false,
      semicolons: 'minimal',
      lineWidth: 120,
    },
  },
  strong: {
    name: 'strong',
    label: 'Strong (Multi-Layer AST + Anti-Tamper)',
    description:
      'Full AST protection: GalaxyProtector anti-tamper & hook guards, split strings, CBC encrypted constant pool with decoys, number obfuscation, proxified locals, jump-state control-flow flattening, closure wrap, mangled identifiers, and byte escaping.',
    transforms: {
      minify: true,
      identifierRenaming: true,
      formatting: true,
      constantFolding: false,
      stringEscaping: true,
      splitStrings: true,
      constantArray: true,
      numberObfuscation: true,
      proxifyLocals: true,
      controlFlowFlattening: true,
      wrapInFunction: true,
      envProxy: false,
      deadCode: false,
      vmVirtualize: false,
      byteFlow: false,
      superoperators: false,
      antiTamper: true,
    },
    renaming: { style: 'mangled' },
    formatting: {
      indentSize: 2,
      useTabs: false,
      preserveComments: false,
      semicolons: 'minimal',
      lineWidth: 120,
    },
  },
  ultra: {
    name: 'ultra',
    label: 'Ultra / Max (IronBrew2 × NashaVM × GalaxyProtector × Luraph × Byte-Flow)',
    description:
      'Maximum protection: IronBrew2 fused superoperators, NashaVM per-proto dynamic salts, GalaxyProtector anti-tamper & hook shield, Byte-Flow non-linear PC permutation, LZ77 dual-segment payload, tuple-permuted randomized opcodes, integrity-coupled dynamic fetch keys, Zartha CBC string encryption, jump-state CFF, env proxy, diamond dead-code, and mangled identifiers.',
    transforms: {
      minify: true,
      identifierRenaming: true,
      formatting: true,
      constantFolding: false,
      stringEscaping: true,
      splitStrings: true,
      constantArray: true,
      numberObfuscation: true,
      proxifyLocals: true,
      controlFlowFlattening: true,
      wrapInFunction: true,
      envProxy: true,
      deadCode: true,
      vmVirtualize: true,
      byteFlow: true,
      superoperators: true,
      antiTamper: true,
    },
    renaming: { style: 'mangled' },
    formatting: {
      indentSize: 2,
      useTabs: false,
      preserveComments: false,
      semicolons: 'minimal',
      lineWidth: 120,
    },
  },
  zartha: {
    name: 'zartha',
    label: 'Zartha (Byte-Flow VM + String Encryption + Anti-Tamper)',
    description:
      'Zartha-inspired Lua 5.1 & Luau protection: Byte-Flow + Superoperator VM virtualization, NashaVM per-proto salts, GalaxyProtector anti-tamper guard, CBC-chained string pool encryption with decoys, BST jump-based control-flow flattening, environment proxy, and mangled identifiers.',
    transforms: {
      minify: true,
      identifierRenaming: true,
      formatting: true,
      constantFolding: false,
      stringEscaping: true,
      splitStrings: true,
      constantArray: true,
      numberObfuscation: true,
      proxifyLocals: true,
      controlFlowFlattening: true,
      wrapInFunction: true,
      envProxy: true,
      deadCode: true,
      vmVirtualize: true,
      byteFlow: true,
      superoperators: true,
      antiTamper: true,
    },
    renaming: { style: 'mangled' },
    formatting: {
      indentSize: 2,
      useTabs: false,
      preserveComments: false,
      semicolons: 'minimal',
      lineWidth: 120,
    },
  },
  fusion: {
    name: 'fusion',
    label: 'Fusion (Prometheus × Hercules × IronBrew2 × NashaVM × GalaxyProtector)',
    description:
      'Maximum protection: Byte-Flow + Superoperator encrypted Pure-Lua VM with NashaVM salts & GalaxyProtector anti-tamper layered with environment proxy, CBC-chained rotated constant pool with decoys, proxified locals, diamond dead-code, BST jump-state control-flow flattening, recursive number obfuscation, closure wrap, mangled identifiers, and byte escaping.',
    transforms: {
      minify: true,
      identifierRenaming: true,
      formatting: true,
      constantFolding: false,
      stringEscaping: true,
      splitStrings: true,
      constantArray: true,
      numberObfuscation: true,
      proxifyLocals: true,
      controlFlowFlattening: true,
      wrapInFunction: true,
      envProxy: true,
      deadCode: true,
      vmVirtualize: true,
      byteFlow: true,
      superoperators: true,
      antiTamper: true,
    },
    renaming: { style: 'mangled' },
    formatting: {
      indentSize: 2,
      useTabs: false,
      preserveComments: false,
      semicolons: 'minimal',
      lineWidth: 120,
    },
  },
  luraph: {
    name: 'luraph',
    label: 'Luraph-Tier (IronBrew2 × NashaVM × GalaxyProtector × Luraph × Luarmor × Zartha)',
    description:
      'Flagship Apex VM tier unifying all 9 obfuscation engines + Byte-Flow: IronBrew2 superoperators, NashaVM per-proto dynamic salts, GalaxyProtector anti-tamper & hook detection, shuffled non-linear bytecode links, LZ77-compressed dual-segment payload, tuple-permuted randomized opcodes with decoy BST handlers, integrity-coupled dynamic fetch keys, mutated numeric constants, LPH_* macro support, CBC string encryption, jump-state CFF, env proxy, and mangled symbols.',
    transforms: {
      minify: true,
      identifierRenaming: true,
      formatting: true,
      constantFolding: false,
      stringEscaping: true,
      splitStrings: true,
      constantArray: true,
      numberObfuscation: true,
      proxifyLocals: true,
      controlFlowFlattening: true,
      wrapInFunction: true,
      envProxy: true,
      deadCode: true,
      vmVirtualize: true,
      byteFlow: true,
      superoperators: true,
      antiTamper: true,
    },
    renaming: { style: 'mangled' },
    formatting: {
      indentSize: 2,
      useTabs: false,
      preserveComments: false,
      semicolons: 'minimal',
      lineWidth: 120,
    },
  },
};

export const DEFAULT_FORMATTING: FormattingOptions = {
  indentSize: 2,
  useTabs: false,
  preserveComments: true,
  semicolons: 'preserve',
  lineWidth: 100,
};

export const DEFAULT_RENAMING: IdentifierRenamingOptions = {
  prefix: '_z',
  style: 'compact',
  preserveGlobals: true,
  preserveExports: true,
  reservedNames: [],
};

export const DEFAULT_VALIDATION: ValidationOptions = {
  enabled: true,
  strict: true,
  roundTripCheck: true,
};

export function createDefaultConfig(
  target: LanguageTarget = 'lua51',
  preset: PresetName = 'strong',
): ZeroLuaConfig {
  const basePreset = preset === 'custom' ? PRESET_DEFINITIONS.none : PRESET_DEFINITIONS[preset];
  return {
    target,
    preset,
    transforms: { ...basePreset.transforms },
    formatting: { ...DEFAULT_FORMATTING, ...basePreset.formatting },
    renaming: {
      ...DEFAULT_RENAMING,
      ...(basePreset.renaming ?? {}),
      reservedNames: [...DEFAULT_RENAMING.reservedNames],
    },
    validation: { ...DEFAULT_VALIDATION },
    useLuaBridge: true,
  };
}

export function resolveConfig(input?: ZeroLuaConfigInput): {
  config: ZeroLuaConfig;
  diagnostics: Diagnostic[];
} {
  const diagnostics: Diagnostic[] = [];

  const target: LanguageTarget = input?.target === 'luau' ? 'luau' : 'lua51';
  if (input?.target !== undefined && input.target !== 'lua51' && input.target !== 'luau') {
    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_CFG_TARGET',
        `Unsupported target "${String(input.target)}". Expected "lua51" or "luau".`,
      ),
    );
  }

  const rawPreset = input?.preset ?? 'balanced';
  const validPresets: PresetName[] = [
    'none',
    'weak',
    'medium',
    'strong',
    'ultra',
    'basic',
    'balanced',
    'zartha',
    'fusion',
    'luraph',
    'custom',
  ];
  const preset: PresetName = validPresets.includes(rawPreset) ? rawPreset : 'balanced';
  if (input?.preset !== undefined && !validPresets.includes(input.preset)) {
    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_CFG_PRESET',
        `Invalid preset "${String(input.preset)}". Expected none, weak, medium, strong, ultra, basic, balanced, zartha, fusion, luraph, or custom.`,
      ),
    );
  }

  const base = createDefaultConfig(target, preset);

  const mergedTransforms: TransformSwitches = {
    ...base.transforms,
    ...(input?.transforms ?? {}),
  };

  const mergedFormatting: FormattingOptions = {
    ...base.formatting,
    ...(input?.formatting ?? {}),
  };

  if (
    typeof mergedFormatting.indentSize !== 'number' ||
    !Number.isInteger(mergedFormatting.indentSize) ||
    mergedFormatting.indentSize < 1 ||
    mergedFormatting.indentSize > 8
  ) {
    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_CFG_INDENT',
        'formatting.indentSize must be an integer between 1 and 8.',
      ),
    );
  }

  const mergedRenaming: IdentifierRenamingOptions = {
    ...base.renaming,
    ...(input?.renaming ?? {}),
    reservedNames: Array.isArray(input?.renaming?.reservedNames)
      ? input.renaming.reservedNames.filter((x): x is string => typeof x === 'string')
      : [...base.renaming.reservedNames],
  };

  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(mergedRenaming.prefix)) {
    diagnostics.push(
      createDiagnostic(
        'error',
        'ZL_CFG_PREFIX',
        `renaming.prefix "${mergedRenaming.prefix}" must be a valid Lua identifier prefix.`,
      ),
    );
  }

  const mergedValidation: ValidationOptions = {
    ...base.validation,
    ...(input?.validation ?? {}),
  };

  return {
    config: {
      target,
      preset,
      transforms: mergedTransforms,
      formatting: mergedFormatting,
      renaming: mergedRenaming,
      validation: mergedValidation,
      useLuaBridge: input?.useLuaBridge ?? true,
    },
    diagnostics,
  };
}
