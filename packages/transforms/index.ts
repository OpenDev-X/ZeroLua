import { PluginRegistry } from '../core/plugins/index.ts';
import { antiTamperPlugin } from './anti-tamper/index.ts';
import { constantArrayPlugin } from './constant-array/index.ts';
import { constantFoldingPlugin } from './constant-folding/index.ts';
import { controlFlowPlugin } from './control-flow/index.ts';
import { deadCodePlugin } from './dead-code/index.ts';
import { envProxyPlugin } from './env-proxy/index.ts';
import { formattingPlugin } from './formatting/index.ts';
import { identifierRenamingPlugin } from './identifiers/index.ts';
import { minifyPlugin } from './minify/index.ts';
import { numberObfuscationPlugin } from './number-obfuscation/index.ts';
import { proxifyLocalsPlugin } from './proxify-locals/index.ts';
import { splitStringsPlugin } from './split-strings/index.ts';
import { vmVirtualizerPlugin } from './vm-virtualizer/index.ts';
import { wrapInFunctionPlugin } from './wrap-in-function/index.ts';

export { antiTamperPlugin } from './anti-tamper/index.ts';
export { constantArrayPlugin } from './constant-array/index.ts';
export { constantFoldingPlugin } from './constant-folding/index.ts';
export { controlFlowPlugin } from './control-flow/index.ts';
export { deadCodePlugin } from './dead-code/index.ts';
export { envProxyPlugin } from './env-proxy/index.ts';
export { formattingPlugin } from './formatting/index.ts';
export { identifierRenamingPlugin } from './identifiers/index.ts';
export { minifyPlugin } from './minify/index.ts';
export { numberObfuscationPlugin } from './number-obfuscation/index.ts';
export { proxifyLocalsPlugin } from './proxify-locals/index.ts';
export { splitStringsPlugin } from './split-strings/index.ts';
export { vmVirtualizerPlugin } from './vm-virtualizer/index.ts';
export { wrapInFunctionPlugin } from './wrap-in-function/index.ts';

export function createDefaultPluginRegistry(): PluginRegistry {
  const registry = new PluginRegistry();
  registry.register(constantFoldingPlugin);
  registry.register(vmVirtualizerPlugin);
  registry.register(antiTamperPlugin);
  registry.register(envProxyPlugin);
  registry.register(splitStringsPlugin);
  registry.register(constantArrayPlugin);
  registry.register(proxifyLocalsPlugin);
  registry.register(deadCodePlugin);
  registry.register(controlFlowPlugin);
  registry.register(numberObfuscationPlugin);
  registry.register(wrapInFunctionPlugin);
  registry.register(identifierRenamingPlugin);
  registry.register(formattingPlugin);
  registry.register(minifyPlugin);
  return registry;
}
