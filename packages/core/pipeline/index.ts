import { runHybridLuaBridge } from '../../adapters/wasmBridge.ts';
import { parseSource } from '../../frontend/index.ts';
import { generateSource } from '../../generator/index.ts';
import { createDefaultPluginRegistry } from '../../transforms/index.ts';
import { resolveSdkMacros } from '../../transforms/lphMacros.ts';
import { validateAst, validateRoundTrip } from '../../validator/index.ts';
import { resolveConfig } from '../config/index.ts';
import { createDiagnostic, hasErrors } from '../diagnostics/index.ts';
import type { PluginRegistry, TransformContext } from '../plugins/index.ts';
import type {
  Diagnostic,
  LanguageTarget,
  TransformResult,
  ValidationResult,
  ZeroLuaConfigInput,
} from '../types.ts';

export class ZeroLuaPipeline {
  readonly registry: PluginRegistry;

  constructor(registry: PluginRegistry = createDefaultPluginRegistry()) {
    this.registry = registry;
  }

  async validate(source: string, target: LanguageTarget, strict = true): Promise<ValidationResult> {
    if (typeof source !== 'string' || source.trim().length === 0) {
      return {
        ok: false,
        target,
        diagnostics: [
          createDiagnostic('error', 'ZL_INPUT_EMPTY', 'Source code input cannot be empty.', 1, 1, target),
        ],
        wasmSyntaxChecked: false,
      };
    }

    const parsed = parseSource(source, target);
    const astValidation = validateAst(parsed.ast, target, strict);
    const diagnostics: Diagnostic[] = [...parsed.diagnostics, ...astValidation.diagnostics];

    let wasmSyntaxChecked = false;
    if (target === 'lua51' && !hasErrors(diagnostics)) {
      const bridgeRes = await runHybridLuaBridge({
        schemaVersion: '1.0',
        operation: 'validate',
        target,
        source,
        options: {
          minify: false,
          stringEscaping: false,
          preserveComments: true,
        },
      });
      wasmSyntaxChecked = true;
      for (const d of bridgeRes.diagnostics) {
        diagnostics.push({ ...d, target });
      }
    }

    return {
      ok: !hasErrors(diagnostics),
      target,
      diagnostics,
      astSummary: astValidation.stats,
      wasmSyntaxChecked,
    };
  }

  async transform(source: string, rawConfig?: ZeroLuaConfigInput): Promise<TransformResult> {
    const started = performance.now();
    const { config, diagnostics: cfgDiags } = resolveConfig(rawConfig);
    const diagnostics: Diagnostic[] = [...cfgDiags];
    const inputBytes = Buffer.byteLength(source ?? '', 'utf8');

    const emptyMetrics = () => ({
      inputBytes,
      outputBytes: 0,
      sizeDeltaBytes: -inputBytes,
      sizeDeltaPercent: 0,
      durationMs: Math.round((performance.now() - started) * 100) / 100,
      passesApplied: [],
      renamedIdentifiers: 0,
      foldedConstants: 0,
      pooledConstants: 0,
      obfuscatedNumbers: 0,
      proxifiedLocals: 0,
      flattenedBlocks: 0,
      proxifiedGlobals: 0,
      deadBranchesInserted: 0,
      vmVirtualizedChunks: 0,
      vmInstructionsEmitted: 0,
      byteFlowShuffledOps: 0,
      superoperatorsFused: 0,
      vmPermutedOpcodes: 0,
      vmJunkInstructionsInjected: 0,
      antiTamperGuards: 0,
      luaVmExecuted: false,
    });

    if (typeof source !== 'string' || source.trim().length === 0) {
      diagnostics.push(
        createDiagnostic('error', 'ZL_INPUT_EMPTY', 'Source code input cannot be empty.', 1, 1, config.target),
      );
    }

    if (hasErrors(diagnostics)) {
      return {
        ok: false,
        target: config.target,
        preset: config.preset,
        output: '',
        diagnostics,
        metrics: emptyMetrics(),
      };
    }

    // 1. Language-specific frontend parsing
    const parsed = parseSource(source, config.target);
    diagnostics.push(...parsed.diagnostics);

    // 2. AST structural validation
    const astVal = validateAst(parsed.ast, config.target, config.validation.strict);
    if (config.validation.enabled) {
      diagnostics.push(...astVal.diagnostics);
    }

    if (hasErrors(diagnostics)) {
      return {
        ok: false,
        target: config.target,
        preset: config.preset,
        output: '',
        diagnostics,
        astSummary: astVal.stats,
        metrics: emptyMetrics(),
      };
    }

    // 3. Resolve and execute transformation plugins
    const { plugins, diagnostics: pluginResolveDiags } = this.registry.resolveForExecution(
      config.target,
      config,
    );
    diagnostics.push(...pluginResolveDiags);

    const ctx: TransformContext = {
      target: config.target,
      config,
      diagnostics,
      stats: {
        renamedIdentifiers: 0,
        foldedConstants: 0,
        pooledConstants: 0,
        obfuscatedNumbers: 0,
        proxifiedLocals: 0,
        flattenedBlocks: 0,
        proxifiedGlobals: 0,
        deadBranchesInserted: 0,
        vmVirtualizedChunks: 0,
        vmInstructionsEmitted: 0,
        byteFlowShuffledOps: 0,
        superoperatorsFused: 0,
        vmPermutedOpcodes: 0,
        vmJunkInstructionsInjected: 0,
        antiTamperGuards: 0,
      },
    };

    let currentAst =
      config.transforms.vmVirtualize ||
      config.transforms.constantArray ||
      config.transforms.controlFlowFlattening
        ? resolveSdkMacros(parsed.ast)
        : parsed.ast;
    const passesApplied: string[] = [];

    for (const plugin of plugins) {
      if (plugin.validateInput) {
        const inputDiags = plugin.validateInput(currentAst, ctx);
        diagnostics.push(...inputDiags);
        if (hasErrors(inputDiags)) break;
      }
      const res = plugin.run(currentAst, ctx);
      diagnostics.push(...res.diagnostics);
      currentAst = res.ast;
      if (res.applied) {
        passesApplied.push(plugin.id);
      }
    }

    // 4. Generate target source (or pass-through if no TS transforms enabled)
    const anyTsTransforms = Object.entries(config.transforms).some(
      ([k, v]) => k !== 'stringEscaping' && v === true,
    );

    let output = anyTsTransforms
      ? generateSource(currentAst, {
          minify: config.transforms.minify,
          formatting: config.formatting,
        })
      : source;

    // 5. Hybrid Lua WASM processing layer (Lua stringEscaping + Lua 5.1 VM verification)
    let luaVmExecuted = false;
    if (config.useLuaBridge !== false && (config.transforms.stringEscaping || config.target === 'lua51')) {
      const bridgeRes = await runHybridLuaBridge({
        schemaVersion: '1.0',
        operation: 'transform',
        target: config.target,
        source: output,
        options: {
          minify: config.transforms.minify,
          stringEscaping: config.transforms.stringEscaping,
          preserveComments: config.formatting.preserveComments,
        },
      });
      luaVmExecuted = true;
      if (bridgeRes.output !== undefined) {
        output = bridgeRes.output;
      }
      if (config.transforms.stringEscaping) {
        passesApplied.push('lua-vm-string-escape');
      }
      for (const d of bridgeRes.diagnostics) {
        diagnostics.push({ ...d, target: config.target });
      }
    }

    // 6. Attach ZeroLua protection header comment on transformed outputs
    if (
      (passesApplied.length > 0 || anyTsTransforms) &&
      !hasErrors(diagnostics) &&
      !output.startsWith('--Protected Using ZeroLua')
    ) {
      output = `--Protected Using ZeroLua\n${output}`;
    }

    // 7. Post-transform round-trip syntax validation
    if (config.validation.enabled && config.validation.roundTripCheck && !hasErrors(diagnostics)) {
      const rtDiags = validateRoundTrip(output, config.target);
      diagnostics.push(...rtDiags);
    }

    const outputBytes = Buffer.byteLength(output, 'utf8');
    const sizeDeltaBytes = outputBytes - inputBytes;
    const sizeDeltaPercent =
      inputBytes > 0 ? Math.round(((outputBytes - inputBytes) / inputBytes) * 1000) / 10 : 0;

    return {
      ok: !hasErrors(diagnostics),
      target: config.target,
      preset: config.preset,
      output,
      diagnostics,
      astSummary: astVal.stats,
      metrics: {
        inputBytes,
        outputBytes,
        sizeDeltaBytes,
        sizeDeltaPercent,
        durationMs: Math.round((performance.now() - started) * 100) / 100,
        passesApplied,
        renamedIdentifiers: ctx.stats.renamedIdentifiers,
        foldedConstants: ctx.stats.foldedConstants,
        pooledConstants: ctx.stats.pooledConstants,
        obfuscatedNumbers: ctx.stats.obfuscatedNumbers,
        proxifiedLocals: ctx.stats.proxifiedLocals,
        flattenedBlocks: ctx.stats.flattenedBlocks,
        proxifiedGlobals: ctx.stats.proxifiedGlobals,
        deadBranchesInserted: ctx.stats.deadBranchesInserted,
        vmVirtualizedChunks: ctx.stats.vmVirtualizedChunks,
        vmInstructionsEmitted: ctx.stats.vmInstructionsEmitted,
        byteFlowShuffledOps: ctx.stats.byteFlowShuffledOps,
        superoperatorsFused: ctx.stats.superoperatorsFused,
        vmPermutedOpcodes: ctx.stats.vmPermutedOpcodes,
        vmJunkInstructionsInjected: ctx.stats.vmJunkInstructionsInjected,
        antiTamperGuards: ctx.stats.antiTamperGuards,
        luaVmExecuted,
      },
    };
  }
}

export const defaultPipeline = new ZeroLuaPipeline();
