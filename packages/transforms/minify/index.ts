import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type { Chunk } from '../../frontend/shared/ast.ts';

export const minifyPlugin: TransformPlugin = {
  id: 'minify',
  name: 'Source Minification',
  priority: 'P0',
  supportedTargets: ['lua51', 'luau'],
  description: 'Strips comments and collapses redundant whitespace while preserving Lua token boundaries.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.minify;
  },
  run(ast: Chunk, _ctx: TransformContext): TransformPassResult {
    return {
      ast: {
        ...ast,
        comments: [],
      },
      applied: true,
      diagnostics: [],
    };
  },
};
