import { displayPath } from "./fs.js";
import { printable } from "./text.js";
import type { Diagnostic, Severity } from "./types.js";

const MARK: Record<Severity, string> = {
  error: "✗",
  warning: "!",
  info: "•",
};

/** One report line; the path is shown relative to `cwd` (or `~`) when that is shorter. */
export function formatDiagnostic(diag: Diagnostic, cwd: string = process.cwd()): string {
  const loc = diag.path ? ` (${displayPath(diag.path, cwd)})` : "";
  return `${MARK[diag.severity]} [${diag.severity}] ${printable(diag.message)}${loc}`;
}

export function hasErrors(diagnostics: Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === "error");
}

export function countBySeverity(diagnostics: Diagnostic[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  for (const diag of diagnostics) {
    counts[diag.severity] += 1;
  }
  return counts;
}
