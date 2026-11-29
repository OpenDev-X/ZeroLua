import { Check, Copy, Download, Play, ShieldAlert, CheckCircle2, Terminal } from 'lucide-react';
import { useState } from 'react';
import type {
  LanguageTarget,
  PresetName,
  SandboxExecutionResult,
  TransformResult,
  TransformSwitches,
  ValidationResult,
} from '../types/api.ts';

interface WorkbenchViewProps {
  apiKey: string;
  onApiKeyChange: (key: string) => void;
  authRequired: boolean;
}

const SAMPLE_LUA51 = `-- ZeroLua Lua 5.1 Sample Fixture
local function computeChecksum(items, multiplier)
  local total = 0
  local factor = 14
  for index = 1, #items do
    local entry = items[index]
    total = total + (entry.value * multiplier) + factor
  end
  return total
end

local inventory = {
  { name = "core", value = 5 },
  { name = "bridge", value = 8 },
}

local result = computeChecksum(inventory, 2)
print("ZeroLua Checksum:", result)
`;

const SAMPLE_LUAU = `-- ZeroLua Luau Sample Fixture
export type TelemetryPacket = {
  deviceId: string,
  samples: { number },
}

@native
local function summarizePacket(packet: TelemetryPacket, scale: number): string
  local accumulator: number = 0
  for i = 1, #packet.samples do
    local reading = packet.samples[i]
    if reading <= 0 then
      continue
    end
    accumulator += reading * scale
  end
  local status = if accumulator >= 20 then "nominal" else "low"
  return \`{packet.deviceId}:{status}:{accumulator}\`
end

local out = summarizePacket({ deviceId = "node-01", samples = { 4, 0, 9 } }, 2)
print(out)
`;

const PRESET_SWITCHES: Record<Exclude<PresetName, 'custom'>, TransformSwitches> = {
  none: {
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
  weak: {
    minify: true,
    identifierRenaming: false,
    formatting: true,
    constantFolding: false,
    stringEscaping: true,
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
  basic: {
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
  balanced: {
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
  medium: {
    minify: true,
    identifierRenaming: true,
    formatting: true,
    constantFolding: false,
    stringEscaping: true,
    splitStrings: true,
    constantArray: true,
    numberObfuscation: true,
    proxifyLocals: false,
    controlFlowFlattening: false,
    wrapInFunction: true,
    envProxy: false,
    deadCode: false,
    vmVirtualize: false,
    byteFlow: false,
    superoperators: false,
    antiTamper: false,
  },
  strong: {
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
  ultra: {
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
  zartha: {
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
  fusion: {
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
  luraph: {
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
};

export function WorkbenchView({ apiKey, onApiKeyChange, authRequired }: WorkbenchViewProps) {
  const [target, setTarget] = useState<LanguageTarget>('lua51');
  const [preset, setPreset] = useState<PresetName>('ultra');
  const [source, setSource] = useState<string>(SAMPLE_LUA51);
  const [transforms, setTransforms] = useState<TransformSwitches>(PRESET_SWITCHES.ultra);
  const [mangledNames, setMangledNames] = useState<boolean>(true);
  const [running, setRunning] = useState(false);
  const [validating, setValidating] = useState(false);
  const [verifyingExec, setVerifyingExec] = useState(false);

  const [transformResult, setTransformResult] = useState<TransformResult | null>(null);
  const [validationResult, setValidationResult] = useState<ValidationResult | null>(null);
  const [execComparison, setExecComparison] = useState<{
    original: SandboxExecutionResult;
    transformed: SandboxExecutionResult;
    matched: boolean;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedOut, setCopiedOut] = useState(false);

  const buildHeaders = (): HeadersInit => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey.trim()) {
      headers['Authorization'] = `Bearer ${apiKey.trim()}`;
    }
    return headers;
  };

  const handleTargetSwitch = (nextTarget: LanguageTarget) => {
    setTarget(nextTarget);
    setSource(nextTarget === 'luau' ? SAMPLE_LUAU : SAMPLE_LUA51);
    setTransformResult(null);
    setValidationResult(null);
    setExecComparison(null);
    setErrorMsg(null);
  };

  const handlePresetChange = (nextPreset: PresetName) => {
    setPreset(nextPreset);
    if (nextPreset !== 'custom') {
      setTransforms({ ...PRESET_SWITCHES[nextPreset] });
      setMangledNames(
        nextPreset === 'medium' ||
          nextPreset === 'strong' ||
          nextPreset === 'ultra' ||
          nextPreset === 'zartha' ||
          nextPreset === 'fusion' ||
          nextPreset === 'luraph',
      );
    }
  };

  const togglePass = (key: keyof TransformSwitches) => {
    setPreset('custom');
    setTransforms((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleValidate = async () => {
    setValidating(true);
    setErrorMsg(null);
    setExecComparison(null);
    try {
      const res = await fetch('/api/v1/validate', {
        method: 'POST',
        headers: buildHeaders(),
        body: JSON.stringify({ source, target, strict: true }),
      });
      const data = (await res.json()) as ValidationResult;
      if (res.status === 401 && data.error) {
        setErrorMsg(data.error);
      }
      setValidationResult(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Validation request failed.');
    } finally {
      setValidating(false);
    }
  };

  const handleTransform = async () => {
    setRunning(true);
    setErrorMsg(null);
    setValidationResult(null);
    setExecComparison(null);
    try {
      const res = await fetch('/api/v1/transform', {
        method: 'POST',
        headers: buildHeaders(),
        body: JSON.stringify({
          source,
          target,
          preset,
          transforms,
          renaming: {
            style: mangledNames ? 'mangled' : 'compact',
          },
        }),
      });
      const data = (await res.json()) as TransformResult;
      if (res.status === 401 && data.error) {
        setErrorMsg(data.error);
      }
      setTransformResult(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Transform request failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleVerifyExecution = async () => {
    if (!transformResult?.output || target !== 'lua51') return;
    setVerifyingExec(true);
    setErrorMsg(null);
    try {
      const [origRes, txRes] = await Promise.all([
        fetch('/api/v1/execute', {
          method: 'POST',
          headers: buildHeaders(),
          body: JSON.stringify({ source, target: 'lua51' }),
        }),
        fetch('/api/v1/execute', {
          method: 'POST',
          headers: buildHeaders(),
          body: JSON.stringify({ source: transformResult.output, target: 'lua51' }),
        }),
      ]);
      const original = (await origRes.json()) as SandboxExecutionResult;
      const transformed = (await txRes.json()) as SandboxExecutionResult;
      const matched =
        original.ok &&
        transformed.ok &&
        JSON.stringify(original.logs) === JSON.stringify(transformed.logs);
      setExecComparison({ original, transformed, matched });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sandbox verification failed.');
    } finally {
      setVerifyingExec(false);
    }
  };

  const handleCopyOutput = async () => {
    if (!transformResult?.output) return;
    await navigator.clipboard.writeText(transformResult.output);
    setCopiedOut(true);
    setTimeout(() => setCopiedOut(false), 1800);
  };

  const handleDownloadOutput = () => {
    if (!transformResult?.output) return;
    const ext = target === 'luau' ? 'luau' : 'lua';
    const blob = new Blob([transformResult.output], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `zerolua-output.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const activeDiagnostics =
    transformResult?.diagnostics ?? validationResult?.diagnostics ?? [];

  return (
    <div className="space-y-6">
      {/* Configuration Toolbar */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4">
            {/* Target Segmented Selector */}
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
              <button
                type="button"
                onClick={() => handleTargetSwitch('lua51')}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  target === 'lua51'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Lua 5.1
              </button>
              <button
                type="button"
                onClick={() => handleTargetSwitch('luau')}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  target === 'luau'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Luau
              </button>
            </div>

            {/* Preset Selector */}
            <div className="flex items-center gap-2">
              <label htmlFor="preset-select" className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Preset
              </label>
              <select
                id="preset-select"
                value={preset}
                onChange={(e) => handlePresetChange(e.target.value as PresetName)}
                className="px-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="ultra">ultra (IronBrew2 × NashaVM × GalaxyProtector × Byte-Flow VM)</option>
                <option value="luraph">luraph (Full 9-Engine Apex VM + Superoperators + Anti-Tamper)</option>
                <option value="strong">strong (Jump CFF + String Pool + Anti-Tamper + Proxify)</option>
                <option value="medium">medium (String Pool + Split + Numbers + Rename)</option>
                <option value="weak">weak (Byte Escape + Minify)</option>
                <option value="zartha">zartha (Zartha VM + Superoperators + Anti-Tamper)</option>
                <option value="fusion">fusion (Prometheus × Hercules × IronBrew2 × NashaVM)</option>
                <option value="balanced">balanced (Rename + Fold + Minify)</option>
                <option value="basic">basic (Clean &amp; Minify)</option>
                <option value="none">none (Pass-through)</option>
                <option value="custom">custom</option>
              </select>
            </div>

            {authRequired && (
              <div className="flex items-center gap-2">
                <label htmlFor="wb-api-key" className="text-xs font-medium text-amber-600 dark:text-amber-400">
                  Bearer Key
                </label>
                <input
                  id="wb-api-key"
                  type="password"
                  value={apiKey}
                  onChange={(e) => onApiKeyChange(e.target.value)}
                  placeholder="Required by server"
                  className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 w-44"
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleValidate}
              disabled={validating || running}
              className="px-4 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {validating ? 'Validating...' : 'Validate Syntax'}
            </button>
            <button
              type="button"
              onClick={handleTransform}
              disabled={running || validating}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              {running ? 'Running Pipeline...' : 'Run Pipeline'}
            </button>
          </div>
        </div>

        {/* Transform Switches */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
          {(
            [
              ['vmVirtualize', 'NashaVM × Zartha Bytecode VM'],
              ['byteFlow', 'Byte-Flow Instruction Scrambling'],
              ['superoperators', 'IronBrew2 Superoperator Fusion'],
              ['antiTamper', 'GalaxyProtector Anti-Tamper'],
              ['envProxy', 'Environment Global Proxy'],
              ['splitStrings', 'Split Strings'],
              ['constantArray', 'Zartha String Encryption Pool'],
              ['numberObfuscation', 'Recursive Number Obf.'],
              ['proxifyLocals', 'Proxify Locals'],
              ['deadCode', 'Diamond Dead-Code'],
              ['controlFlowFlattening', 'Control-Flow Flattening (Jump State Machine)'],
              ['wrapInFunction', 'Wrap In Closure'],
              ['identifierRenaming', 'Identifier Renaming'],
              ['stringEscaping', 'Lua VM Byte-Escape'],
              ['minify', 'Minify Output'],
              ['formatting', 'Formatting Cleanup'],
              ['constantFolding', 'Constant Folding'],
            ] as Array<[keyof TransformSwitches, string]>
          ).map(([key, label]) => (
            <label key={key} className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={transforms[key]}
                onChange={() => togglePass(key)}
                className="rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-500"
              />
              <span>{label}</span>
            </label>
          ))}
          <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={mangledNames}
              onChange={() => {
                setPreset('custom');
                setMangledNames((v) => !v);
              }}
              className="rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-500"
            />
            <span>Mangled Hex/Il1 Names</span>
          </label>
        </div>
      </section>

      {errorMsg && (
        <div className="rounded-lg border border-red-300 dark:border-red-900/60 bg-white dark:bg-slate-900 px-4 py-3 text-xs text-red-600 dark:text-red-400">
          {errorMsg}
        </div>
      )}

      {/* Dual Code Panes */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        {/* Source Editor */}
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800">
            <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
              Source Input · {target === 'luau' ? 'Luau' : 'Lua 5.1'}
            </div>
            <button
              type="button"
              onClick={() => handleTargetSwitch(target)}
              className="text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              Reset Sample
            </button>
          </div>
          <textarea
            value={source}
            onChange={(e) => setSource(e.target.value)}
            spellCheck={false}
            aria-label="Lua source input"
            className="w-full h-96 p-4 font-mono text-xs leading-6 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 resize-y focus:outline-none"
          />
        </div>

        {/* Transformed Output */}
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800">
            <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
              Transformed Output
            </div>
            <div className="flex items-center gap-3">
              {target === 'lua51' && transformResult?.ok && (
                <button
                  type="button"
                  onClick={handleVerifyExecution}
                  disabled={verifyingExec}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Terminal className="w-3.5 h-3.5" />
                  {verifyingExec ? 'Verifying...' : 'Verify Behavior in VM'}
                </button>
              )}
              {transformResult?.output && (
                <>
                  <button
                    type="button"
                    onClick={handleCopyOutput}
                    className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedOut ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedOut ? 'Copied' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadOutput}
                    className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download
                  </button>
                </>
              )}
            </div>
          </div>

          {running || validating ? (
            <div className="p-4 space-y-3 h-96 bg-slate-50 dark:bg-slate-950">
              <div className="h-4 w-3/4 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
              <div className="h-4 w-1/2 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
              <div className="h-4 w-5/6 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
            </div>
          ) : transformResult ? (
            <pre className="w-full h-96 p-4 font-mono text-xs leading-6 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-auto whitespace-pre-wrap break-all">
              {transformResult.ok
                ? transformResult.output
                : 'Transformation aborted due to validation errors. See diagnostics below.'}
            </pre>
          ) : validationResult ? (
            <div className="h-96 p-6 bg-slate-50 dark:bg-slate-950 flex flex-col justify-center items-start gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold">
                {validationResult.ok ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    <span className="text-emerald-600 dark:text-emerald-400">
                      Syntax &amp; AST Validation Passed
                    </span>
                  </>
                ) : (
                  <>
                    <ShieldAlert className="w-4 h-4 text-red-500" />
                    <span className="text-red-600 dark:text-red-400">
                      Validation Failed
                    </span>
                  </>
                )}
              </div>
              {validationResult.astSummary && (
                <p className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                  {validationResult.astSummary.statementCount} statements ·{' '}
                  {validationResult.astSummary.localDeclarations} local declarations ·{' '}
                  {validationResult.astSummary.functionDeclarations} functions ·{' '}
                  {validationResult.astSummary.typeDeclarations} type aliases
                  {validationResult.wasmSyntaxChecked ? ' · Verified via Lua WASM load()' : ''}
                </p>
              )}
            </div>
          ) : (
            <div className="h-96 p-6 bg-slate-50 dark:bg-slate-950 flex flex-col justify-center items-center text-center">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No transformation executed yet
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-sm">
                Select Lua 5.1 or Luau, choose the Fusion Prometheus × Hercules preset or individual passes above, and click Run Pipeline.
              </p>
            </div>
          )}
        </div>
      </section>

      {/* Metrics Strip */}
      {transformResult && (
        <section className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Input</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.inputBytes} B
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Output</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.outputBytes} B
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Global Proxies</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.proxifiedGlobals}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Pooled Strs</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.pooledConstants}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Obf. Numbers</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.obfuscatedNumbers}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Proxified Locals</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.proxifiedLocals}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Dead Branches</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.deadBranchesInserted}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Flattened</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.flattenedBlocks}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">VM Opcodes</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.vmInstructionsEmitted}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Byte-Flow Ops</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.byteFlowShuffledOps}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Superoperators</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.superoperatorsFused}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Permuted Ops</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.vmPermutedOpcodes}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">VM Junk Ops</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.vmJunkInstructionsInjected}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Anti-Tamper</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.antiTamperGuards}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Renamed</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.renamedIdentifiers}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Duration</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {transformResult.metrics.durationMs} ms
            </div>
          </div>
          {transformResult.metrics.passesApplied.length > 0 && (
            <div className="col-span-2 sm:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-600 dark:text-slate-400 font-mono">
              Passes ({transformResult.metrics.passesApplied.length}):{' '}
              <span className="text-slate-900 dark:text-slate-200">
                {transformResult.metrics.passesApplied.join(' -> ')}
              </span>
            </div>
          )}
        </section>
      )}

      {/* Behavior Preservation Verification Result */}
      {execComparison && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Sandboxed WASM VM Behavior Comparison
            </h3>
            <span
              className={`text-xs font-medium ${
                execComparison.matched
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-red-600 dark:text-red-400'
              }`}
            >
              {execComparison.matched ? 'Output Matched Identically' : 'Output Mismatch Detected'}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
              <div className="text-xs text-slate-500 dark:text-slate-400 mb-1.5 font-mono tabular-nums">
                Original Output ({execComparison.original.durationMs} ms)
              </div>
              <pre className="font-mono text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                {execComparison.original.ok
                  ? execComparison.original.logs.join('\n') || '(no print output)'
                  : execComparison.original.error}
              </pre>
            </div>
            <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
              <div className="text-xs text-slate-500 dark:text-slate-400 mb-1.5 font-mono tabular-nums">
                Transformed Output ({execComparison.transformed.durationMs} ms)
              </div>
              <pre className="font-mono text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                {execComparison.transformed.ok
                  ? execComparison.transformed.logs.join('\n') || '(no print output)'
                  : execComparison.transformed.error}
              </pre>
            </div>
          </div>
        </section>
      )}

      {/* Diagnostics Table */}
      {activeDiagnostics.length > 0 && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-900 dark:text-slate-100">
            Diagnostics ({activeDiagnostics.length})
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {activeDiagnostics.map((d, idx) => (
              <div key={`${d.code}-${idx}`} className="px-5 py-3 flex items-start gap-4 text-xs">
                <span
                  className={`font-mono font-semibold uppercase w-16 shrink-0 ${
                    d.severity === 'error'
                      ? 'text-red-600 dark:text-red-400'
                      : d.severity === 'warning'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-blue-600 dark:text-blue-400'
                  }`}
                >
                  {d.severity}
                </span>
                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 w-16 shrink-0">
                  {d.line}:{d.column}
                </span>
                <span className="font-mono text-slate-700 dark:text-slate-300 shrink-0">
                  {d.code}
                </span>
                <span className="text-slate-700 dark:text-slate-300">{d.message}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
