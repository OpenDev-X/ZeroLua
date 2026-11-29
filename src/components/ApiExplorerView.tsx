import { Check, Copy, Send } from 'lucide-react';
import { useState } from 'react';
import type { EngineStatus } from '../types/api.ts';

interface ApiExplorerViewProps {
  status: EngineStatus | null;
  apiKey: string;
  onApiKeyChange: (key: string) => void;
}

const DEFAULT_BODY_TRANSFORM = JSON.stringify(
  {
    target: 'lua51',
    preset: 'balanced',
    source: 'local greeting = "Hello" .. " ZeroLua"\nprint(greeting)',
  },
  null,
  2,
);

const DEFAULT_BODY_VALIDATE = JSON.stringify(
  {
    target: 'luau',
    strict: true,
    source: 'local x: number = 42\nprint(x)',
  },
  null,
  2,
);

export function ApiExplorerView({ status, apiKey, onApiKeyChange }: ApiExplorerViewProps) {
  const [selectedEndpoint, setSelectedEndpoint] = useState<string>('POST /api/v1/transform');
  const [requestBody, setRequestBody] = useState<string>(DEFAULT_BODY_TRANSFORM);
  const [responseText, setResponseText] = useState<string>('');
  const [responseMeta, setResponseMeta] = useState<{ status: number; durationMs: number } | null>(null);
  const [sending, setSending] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  const handleSelectEndpoint = (key: string) => {
    setSelectedEndpoint(key);
    if (key === 'POST /api/v1/transform') setRequestBody(DEFAULT_BODY_TRANSFORM);
    else if (key === 'POST /api/v1/validate') setRequestBody(DEFAULT_BODY_VALIDATE);
    else if (key === 'POST /api/v1/execute') {
      setRequestBody(JSON.stringify({ target: 'lua51', source: 'print("ok", 10 + 5)' }, null, 2));
    } else {
      setRequestBody('');
    }
  };

  const handleSend = async () => {
    setSending(true);
    const [method, path] = selectedEndpoint.split(' ') as ['GET' | 'POST', string];
    const started = performance.now();
    try {
      const headers: Record<string, string> = {};
      if (method === 'POST') headers['Content-Type'] = 'application/json';
      if (apiKey.trim()) headers['Authorization'] = `Bearer ${apiKey.trim()}`;

      const res = await fetch(path, {
        method,
        headers,
        body: method === 'POST' ? requestBody : undefined,
      });
      const text = await res.text();
      let formatted = text;
      try {
        formatted = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // leave plain text
      }
      setResponseText(formatted);
      setResponseMeta({
        status: res.status,
        durationMs: Math.round((performance.now() - started) * 10) / 10,
      });
    } catch (err) {
      setResponseText(err instanceof Error ? err.message : String(err));
      setResponseMeta(null);
    } finally {
      setSending(false);
    }
  };

  const curlSnippet = `curl -X POST "${origin}/api/v1/transform" \\
  -H "Content-Type: application/json" \\${
    status?.authRequired ? '\n  -H "Authorization: Bearer YOUR_ZEROLUA_API_KEY" \\' : ''
  }
  -d '{
    "target": "lua51",
    "preset": "balanced",
    "source": "local x = 1 + 2; print(x)"
  }'`;

  const tsSnippet = `const response = await fetch("${origin}/api/v1/transform", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",${
      status?.authRequired ? '\n    "Authorization": `Bearer ${process.env.ZEROLUA_API_KEY}`,' : ''
    }
  },
  body: JSON.stringify({
    target: "luau",
    preset: "balanced",
    source: "local count: number = 10\\nprint(count)",
  }),
});

const result = await response.json();`;

  const handleCopyCurl = async () => {
    await navigator.clipboard.writeText(curlSnippet);
    setCopiedCurl(true);
    setTimeout(() => setCopiedCurl(false), 1800);
  };

  return (
    <div className="space-y-6">
      {/* Integration Overview */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              External Service REST Integration
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              Base URL:{' '}
              <span className="font-mono text-slate-900 dark:text-slate-200">{origin}/api/v1</span>
              <span aria-hidden="true"> · </span>
              Authentication:{' '}
              <span>
                {status?.authRequired
                  ? 'Bearer token required (ZEROLUA_API_KEY configured)'
                  : 'Open mode (set ZEROLUA_API_KEY secret to require Bearer auth)'}
              </span>
            </p>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="api-explorer-key" className="text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
              Bearer Token
            </label>
            <input
              id="api-explorer-key"
              type="password"
              value={apiKey}
              onChange={(e) => onApiKeyChange(e.target.value)}
              placeholder={status?.authRequired ? 'Enter ZEROLUA_API_KEY' : 'Optional if unset'}
              className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 w-52"
            />
          </div>
        </div>
      </section>

      {/* Interactive Request Runner */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <label htmlFor="endpoint-select" className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Endpoint
            </label>
            <select
              id="endpoint-select"
              value={selectedEndpoint}
              onChange={(e) => handleSelectEndpoint(e.target.value)}
              className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              <option value="GET /api/v1/status">GET /api/v1/status</option>
              <option value="GET /api/v1/presets">GET /api/v1/presets</option>
              <option value="POST /api/v1/validate">POST /api/v1/validate</option>
              <option value="POST /api/v1/transform">POST /api/v1/transform</option>
              <option value="POST /api/v1/execute">POST /api/v1/execute</option>
            </select>
          </div>

          <button
            type="button"
            onClick={handleSend}
            disabled={sending}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {sending ? 'Sending...' : 'Send Request'}
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
          <div className="flex flex-col">
            <div className="px-4 py-2.5 text-xs font-medium text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              JSON Request Payload
            </div>
            {selectedEndpoint.startsWith('GET ') ? (
              <div className="h-72 p-4 text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950">
                GET requests do not take a JSON body. Click Send Request to probe this endpoint.
              </div>
            ) : (
              <textarea
                value={requestBody}
                onChange={(e) => setRequestBody(e.target.value)}
                spellCheck={false}
                aria-label="API JSON payload"
                className="w-full h-72 p-4 font-mono text-xs leading-6 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 resize-none focus:outline-none"
              />
            )}
          </div>

          <div className="flex flex-col">
            <div className="flex items-center justify-between px-4 py-2.5 text-xs font-medium text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <span>JSON Response</span>
              {responseMeta && (
                <span
                  className={`font-mono tabular-nums ${
                    responseMeta.status < 300
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  HTTP {responseMeta.status} · {responseMeta.durationMs} ms
                </span>
              )}
            </div>
            <pre className="w-full h-72 p-4 font-mono text-xs leading-6 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-auto">
              {responseText || 'Click Send Request to inspect the live JSON response.'}
            </pre>
          </div>
        </div>
      </section>

      {/* Integration Code Snippets */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800">
            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">cURL Example</span>
            <button
              type="button"
              onClick={handleCopyCurl}
              className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              {copiedCurl ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCurl ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="p-4 font-mono text-xs leading-6 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 overflow-x-auto">
            {curlSnippet}
          </pre>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-900 dark:text-slate-100">
            Node / TypeScript Fetch Example
          </div>
          <pre className="p-4 font-mono text-xs leading-6 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 overflow-x-auto">
            {tsSnippet}
          </pre>
        </div>
      </section>
    </div>
  );
}
