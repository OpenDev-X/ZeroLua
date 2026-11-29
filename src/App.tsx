import { Activity, Code2, Menu, Moon, RefreshCw, Scale, Server, Sun, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ApiExplorerView } from './components/ApiExplorerView.tsx';
import { LicenseAuditView } from './components/LicenseAuditView.tsx';
import { StatusView } from './components/StatusView.tsx';
import { WorkbenchView } from './components/WorkbenchView.tsx';
import type { EngineStatus } from './types/api.ts';

type TabKey = 'status' | 'workbench' | 'api' | 'licenses';

const TAB_LABELS: Record<TabKey, string> = {
  status: 'Overview & Status',
  workbench: 'Transform Workbench',
  api: 'API Integration',
  licenses: 'License Audit',
};

function getInitialTab(): TabKey {
  if (typeof window === 'undefined') return 'status';
  const hash = window.location.hash.replace('#', '');
  if (hash === 'workbench' || hash === 'api' || hash === 'licenses' || hash === 'status') {
    return hash;
  }
  return 'status';
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>(getInitialTab);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isDark, setIsDark] = useState(true);

  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);

  // Kept strictly in React memory (never localStorage/sessionStorage)
  const [apiKey, setApiKey] = useState('');

  const fetchStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      const res = await fetch('/api/v1/status');
      if (!res.ok) {
        throw new Error(`Status probe returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as EngineStatus;
      setStatus(data);
      setLastCheckedAt(new Date().toLocaleTimeString([], { hour12: false }));
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to reach ZeroLua status endpoint.');
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [isDark]);

  const navigate = (tab: TabKey) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
    if (typeof window !== 'undefined') {
      window.location.hash = tab === 'status' ? '' : tab;
    }
  };

  const navItems: Array<{ key: TabKey; label: string; icon: typeof Activity }> = [
    { key: 'status', label: 'Overview & Status', icon: Activity },
    { key: 'workbench', label: 'Transform Workbench', icon: Code2 },
    { key: 'api', label: 'API Integration', icon: Server },
    { key: 'licenses', label: 'License Audit', icon: Scale },
  ];

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-[#0F172A] text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
        <div className="h-16 px-6 flex items-center border-b border-slate-200 dark:border-slate-800">
          <a
            href="#status"
            onClick={(e) => {
              e.preventDefault();
              navigate('status');
            }}
            className="text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            ZeroLua
          </a>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1">
          {navItems.map(({ key, label, icon: Icon }) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => navigate(key)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100/70 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
            {status ? `v${status.version}` : 'v0.2.0'}
          </span>
          <button
            type="button"
            onClick={() => setIsDark((prev) => !prev)}
            aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{isDark ? 'Light' : 'Dark'}</span>
          </button>
        </div>
      </aside>

      {/* Mobile Sidebar Overlay */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 md:hidden flex">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-64 bg-white dark:bg-[#0F172A] border-r border-slate-200 dark:border-slate-800 flex flex-col">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                ZeroLua
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1">
              {navItems.map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => navigate(key)}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-md whitespace-nowrap ${
                    activeTab === key
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                </button>
              ))}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 md:pl-64 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb Left + Single Primary Action Right */}
        <header className="h-16 px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="md:hidden p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-500 dark:text-slate-400">ZeroLua</span>
              <span className="text-slate-400 dark:text-slate-600" aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {TAB_LABELS[activeTab]}
              </span>
            </div>
          </div>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={fetchStatus}
              disabled={statusLoading}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${statusLoading ? 'animate-spin' : ''}`} />
              <span>{statusLoading ? 'Checking...' : 'Refresh Status'}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'status' && (
            <StatusView
              status={status}
              loading={statusLoading}
              error={statusError}
              lastCheckedAt={lastCheckedAt}
              onRefresh={fetchStatus}
              onNavigate={navigate}
            />
          )}
          {activeTab === 'workbench' && (
            <WorkbenchView
              apiKey={apiKey}
              onApiKeyChange={setApiKey}
              authRequired={status?.authRequired ?? false}
            />
          )}
          {activeTab === 'api' && (
            <ApiExplorerView
              status={status}
              apiKey={apiKey}
              onApiKeyChange={setApiKey}
            />
          )}
          {activeTab === 'licenses' && <LicenseAuditView />}
        </main>
      </div>
    </div>
  );
}
