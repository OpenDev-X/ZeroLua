import { Check, Copy, ExternalLink, RefreshCw, ShieldCheck, AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import type { EngineStatus } from '../types/api.ts';

interface StatusViewProps {
  status: EngineStatus | null;
  loading: boolean;
  error: string | null;
  lastCheckedAt: string | null;
  onRefresh: () => void;
  onNavigate: (tab: 'status' | 'workbench' | 'api' | 'licenses') => void;
}

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function StatusView({
  status,
  loading,
  error,
  lastCheckedAt,
  onRefresh,
  onNavigate,
}: StatusViewProps) {
  const [copiedLink, setCopiedLink] = useState(false);

  const shareUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const handleCopyLink = async () => {
    if (!shareUrl) return;
    await navigator.clipboard.writeText(shareUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  if (loading && !status) {
    return (
      <div className="space-y-6">
        <div className="h-24 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-24 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse"
            />
          ))}
        </div>
        <div className="h-64 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      </div>
    );
  }

  if (error && !status) {
    return (
      <div className="rounded-lg border border-red-300 dark:border-red-900/60 bg-white dark:bg-slate-900 p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-red-600 dark:text-red-400">
              Engine Status Unavailable
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{error}</p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry Probe
          </button>
        </div>
      </div>
    );
  }

  if (!status) return null;

  const isOperational = status.status === 'operational' && status.wasmVm.ready;

  return (
    <div className="space-y-8">
      {/* Primary Engine Readiness Banner */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
              <span>ZeroLua Engine</span>
              <span aria-hidden="true">/</span>
              <span className="font-mono tabular-nums">v{status.version}</span>
              <span aria-hidden="true">·</span>
              <span>Private Monorepo Runtime</span>
              {lastCheckedAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">Checked {lastCheckedAt}</span>
                </>
              )}
            </div>
            <div className="flex items-center gap-3">
              {isOperational ? (
                <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
              )}
              <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
                {isOperational
                  ? 'All Transformation & Validation Services Operational'
                  : 'Engine Running in Degraded Mode'}
              </h1>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
              Dedicated Lua 5.1 and Luau frontends paired with an isolated{' '}
              <span className="font-mono text-slate-800 dark:text-slate-200">
                {status.wasmVm.runtime}
              </span>{' '}
              execution layer ({status.wasmVm.luaVersion}). External integrations can query{' '}
              <span className="font-mono text-slate-800 dark:text-slate-200">/api/v1/*</span>{' '}
              directly.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedLink ? 'Status URL Copied' : 'Copy Status Link'}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('workbench')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open Workbench
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* Live Infrastructure Metrics Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Engine State</div>
          <div
            className={`mt-2 text-lg font-semibold ${
              isOperational ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
            }`}
          >
            {isOperational ? 'Operational' : 'Degraded'}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            Uptime {formatUptime(status.uptimeSeconds)}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Embedded Lua VM</div>
          <div className="mt-2 text-lg font-semibold text-slate-900 dark:text-slate-100">
            {status.wasmVm.ready ? status.wasmVm.luaVersion : 'Offline'}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {status.wasmVm.runtime} · Schema v1.0
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Language Frontends</div>
          <div className="mt-2 text-lg font-semibold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
            {status.targets.length} Targets
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Lua 5.1 · Luau (Typed + AST)
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">API Integration Gate</div>
          <div className="mt-2 text-lg font-semibold text-slate-900 dark:text-slate-100">
            {status.authRequired ? 'Bearer Key Enforced' : 'Open Local Mode'}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {status.endpoints.length} Active Endpoints
          </div>
        </div>
      </section>

      {/* Registered Transformation Passes */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Registered Transformation Passes
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Active modular pipeline passes and declared language target support.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {status.registeredTransforms.length + 1} modules
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-3 px-5 font-medium">Pass ID</th>
                <th className="py-3 px-4 font-medium">Priority</th>
                <th className="py-3 px-4 font-medium">Targets</th>
                <th className="py-3 px-4 font-medium">Runtime Layer</th>
                <th className="py-3 px-5 font-medium">Responsibility</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
              {status.registeredTransforms.map((pass) => (
                <tr
                  key={pass.id}
                  className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                >
                  <td className="py-3 px-5 font-mono text-xs text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {pass.id}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                    {pass.priority}
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    {pass.supportedTargets.join(' · ')}
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    TypeScript AST
                  </td>
                  <td className="py-3 px-5 text-xs text-slate-600 dark:text-slate-400">
                    {pass.description}
                  </td>
                </tr>
              ))}
              <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                <td className="py-3 px-5 font-mono text-xs text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  lua-vm-string-escape
                </td>
                <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                  P1
                </td>
                <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                  lua51 · luau
                </td>
                <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                  Lua WASM (v1.0)
                </td>
                <td className="py-3 px-5 text-xs text-slate-600 dark:text-slate-400">
                  Pure Lua module encoding quoted string literals into decimal byte escapes inside the sandboxed VM.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* Public API Endpoint Summary */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Service Integration Endpoints
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              JSON HTTP routes available for external pipelines, CI runners, and Discord/webhook bots.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('api')}
            className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
          >
            Test in API Explorer
          </button>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {status.endpoints.map((ep) => (
            <div
              key={`${ep.method}-${ep.path}`}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-5 py-3 text-xs"
            >
              <div className="flex items-center gap-3">
                <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 w-10">
                  {ep.method}
                </span>
                <span className="font-mono text-blue-600 dark:text-blue-400">{ep.path}</span>
              </div>
              <div className="flex items-center gap-4 text-slate-600 dark:text-slate-400">
                <span>{ep.description}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono whitespace-nowrap">
                  {ep.auth ? 'Auth Required' : 'Public'}
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
