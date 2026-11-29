import type { TransformContext, TransformPassResult, TransformPlugin } from '../../core/plugins/index.ts';
import type { ZeroLuaConfig } from '../../core/types.ts';
import type { CallExpression, Chunk, FunctionExpression, ReturnStatement } from '../../frontend/shared/ast.ts';

export const wrapInFunctionPlugin: TransformPlugin = {
  id: 'wrap-in-function',
  name: 'Wrap In Function Closure',
  priority: 'P1',
  supportedTargets: ['lua51', 'luau'],
  description: 'Encapsulates the chunk inside an anonymous variadic closure forwarding varargs and return values.',
  isEnabled(config: ZeroLuaConfig): boolean {
    return config.transforms.wrapInFunction;
  },
  run(ast: Chunk, _ctx: TransformContext): TransformPassResult {
    const typeAliases = ast.body.filter((s) => s.type === 'TypeAliasStatement');
    const runtimeBody = ast.body.filter((s) => s.type !== 'TypeAliasStatement' && s.type !== 'EmptyStatement');

    if (runtimeBody.length === 0) {
      return { ast, applied: false, diagnostics: [] };
    }

    const wrapperFn: FunctionExpression = {
      type: 'FunctionExpression',
      parameters: [{ type: 'VarargLiteral' }],
      body: runtimeBody,
    };

    const callExpr: CallExpression = {
      type: 'CallExpression',
      base: wrapperFn,
      arguments: [{ type: 'VarargLiteral' }],
    };

    const returnStmt: ReturnStatement = {
      type: 'ReturnStatement',
      arguments: [callExpr],
    };

    return {
      ast: {
        ...ast,
        body: [...typeAliases, returnStmt],
      },
      applied: true,
      diagnostics: [],
    };
  },
};
