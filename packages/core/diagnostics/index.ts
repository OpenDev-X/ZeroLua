import type { Diagnostic, DiagnosticSeverity, LanguageTarget } from '../types.ts';

export function createDiagnostic(
  severity: DiagnosticSeverity,
  code: string,
  message: string,
  line = 1,
  column = 1,
  target?: LanguageTarget,
  source?: string,
): Diagnostic {
  return {
    severity,
    code,
    message,
    line,
    column,
    target,
    source,
  };
}

export function hasErrors(diagnostics: Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === 'error');
}

export function formatDiagnostic(d: Diagnostic): string {
  const loc = `${d.line}:${d.column}`;
  const prefix = d.severity.toUpperCase();
  const target = d.target ? `[${d.target}] ` : '';
  return `${prefix} ${target}(${d.code}) at ${loc}: ${d.message}`;
}
