import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type { Chunk, Statement } from '../../frontend/shared/ast.ts';

function stripEmpty(stmts: Statement[]): Statement[] {
  return stmts
    .filter((s) => s.type !== 'EmptyStatement')
    .map((s) => {
      switch (s.type) {
        case 'DoStatement':
          return { ...s, body: stripEmpty(s.body) };
        case 'WhileStatement':
          return { ...s, body: stripEmpty(s.body) };
        case 'RepeatStatement':
          return { ...s, body: stripEmpty(s.body) };
        case 'IfStatement':
          return {
            ...s,
            clauses: s.clauses.map((c) => ({ ...c, body: stripEmpty(c.body) })),
          };
        case 'NumericForStatement':
          return { ...s, body: stripEmpty(s.body) };
        case 'GenericForStatement':
          return { ...s, body: stripEmpty(s.body) };
        case 'FunctionDeclaration':
          return { ...s, body: stripEmpty(s.body) };
        default:
          return s;
      }
    });
}

export const formattingPlugin: TransformPlugin = {
  id: 'formatting',
  name: 'Formatting Normalization',
  priority: 'P0',
  supportedTargets: ['lua51', 'luau'],
  description: 'Normalizes statement structure, indentation rules, semicolons, and optional comment preservation.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.formatting;
  },
  run(ast: Chunk, ctx: TransformContext): TransformPassResult {
    const cleaned = stripEmpty(ast.body);
    const nextComments = ctx.config.formatting.preserveComments ? ast.comments : [];
    return {
      ast: {
        ...ast,
        body: cleaned,
        comments: nextComments,
      },
      applied: true,
      diagnostics: [],
    };
  },
};
