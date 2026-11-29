const AUDIT_ROWS = [
  {
    name: 'wasmoon',
    license: 'MIT License',
    compatibility: 'Compatible',
    status: 'Active Runtime',
    notes: 'Executes pure Lua processing modules inside an isolated WebAssembly VM.',
  },
  {
    name: 'prometheus-lua/Prometheus',
    license: 'Prometheus License (Modified MIT)',
    compatibility: 'Conditional (Attribution)',
    status: 'Research Only',
    notes: 'Clean-room implementation used in ZeroLua; no Prometheus source copied.',
  },
  {
    name: 'zeusssz/hercules-obfuscator',
    license: 'Apache-2.0',
    compatibility: 'Compatible (Notice)',
    status: 'Research Only',
    notes: 'Pipeline design studied; clean-room implementation used in ZeroLua.',
  },
  {
    name: 'PY44N/LuaObfuscatorV2',
    license: 'No Explicit License',
    compatibility: 'Incompatible (All Rights Reserved)',
    status: 'Excluded',
    notes: 'Strict zero-copy policy; independent clean-room implementation only.',
  },
  {
    name: 'Federal9999/Luarmor',
    license: 'No Explicit License',
    compatibility: 'Incompatible (All Rights Reserved)',
    status: 'Excluded',
    notes: 'Strict zero-copy policy; independent clean-room implementation only.',
  },
  {
    name: 'VTILServer/Luraph',
    license: 'Mixed (No OSS Core License)',
    compatibility: 'Incompatible for Core Reuse',
    status: 'Excluded',
    notes: 'Strict zero-copy policy; independent clean-room implementation only.',
  },
];

export function LicenseAuditView() {
  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Private Repository &amp; MIT License Governance
        </h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 max-w-3xl leading-relaxed">
          ZeroLua is developed as a private modular monorepo targeting the MIT License. All external
          repositories referenced during Phase 0 research were audited for provenance and license
          compatibility before implementation. Clean-room Lua 5.1 and Luau frontends ensure zero
          unlicensed third-party code enters the codebase.
        </p>
      </section>

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Third-Party Dependency &amp; Reference Audit
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-3 px-5 font-medium">Component / Reference</th>
                <th className="py-3 px-4 font-medium">Audited License</th>
                <th className="py-3 px-4 font-medium">MIT Compatibility</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-5 font-medium">Governance Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {AUDIT_ROWS.map((row) => (
                <tr key={row.name} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                  <td className="py-3 px-5 font-mono text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {row.name}
                  </td>
                  <td className="py-3 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {row.license}
                  </td>
                  <td className="py-3 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {row.compatibility}
                  </td>
                  <td
                    className={`py-3 px-4 font-medium whitespace-nowrap ${
                      row.status === 'Active Runtime'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : row.status === 'Excluded'
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {row.status}
                  </td>
                  <td className="py-3 px-5 text-slate-600 dark:text-slate-400">{row.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
