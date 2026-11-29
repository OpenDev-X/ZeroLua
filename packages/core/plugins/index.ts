import { createDiagnostic } from '../diagnostics/index.ts';
import type { Diagnostic, LanguageTarget, ZeroLuaConfig } from '../types.ts';
import type { Chunk } from '../../frontend/shared/ast.ts';

export interface TransformContext {
  target: LanguageTarget;
  config: ZeroLuaConfig;
  diagnostics: Diagnostic[];
  stats: {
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
  };
}

export interface TransformPassResult {
  ast: Chunk;
  applied: boolean;
  diagnostics: Diagnostic[];
}

export interface TransformPlugin {
  id: string;
  name: string;
  priority: 'P0' | 'P1' | 'P2';
  supportedTargets: LanguageTarget[];
  description: string;
  isEnabled(config: ZeroLuaConfig): boolean;
  validateInput?(ast: Chunk, ctx: TransformContext): Diagnostic[];
  run(ast: Chunk, ctx: TransformContext): TransformPassResult;
}

export class PluginRegistry {
  private readonly plugins = new Map<string, TransformPlugin>();

  register(plugin: TransformPlugin): void {
    if (this.plugins.has(plugin.id)) {
      throw new Error(`Duplicate ZeroLua transform plugin id: ${plugin.id}`);
    }
    this.plugins.set(plugin.id, plugin);
  }

  get(id: string): TransformPlugin | undefined {
    return this.plugins.get(id);
  }

  list(): TransformPlugin[] {
    return Array.from(this.plugins.values());
  }

  resolveForExecution(target: LanguageTarget, config: ZeroLuaConfig): {
    plugins: TransformPlugin[];
    diagnostics: Diagnostic[];
  } {
    const enabled: TransformPlugin[] = [];
    const diagnostics: Diagnostic[] = [];

    for (const plugin of this.plugins.values()) {
      if (!plugin.isEnabled(config)) continue;
      if (!plugin.supportedTargets.includes(target)) {
        diagnostics.push(
          createDiagnostic(
            'warning',
            'ZL_PLUGIN_UNSUPPORTED_TARGET',
            `Transform "${plugin.id}" does not support target "${target}" and was skipped.`,
            1,
            1,
            target,
          ),
        );
        continue;
      }
      enabled.push(plugin);
    }

    return { plugins: enabled, diagnostics };
  }
}
