// `vibetracker import viberank <url-or-handle>` / `vibetracker import --from viberank <url-or-handle>`
// Thin CLI wrapper over the shared core Viberank parser & overlap-deduping record importer
// (`packages/core/src/import/`). Zero duplicated parsing or spreading logic.

import {
  IMPORT_OPERATION,
  IMPORT_SOURCES,
  NO_MODEL_DETAIL,
  OTHER_MODELS,
  applyImport,
  importSourceOfProvider,
  isImportRecord,
  isLegacyViberankSpread,
  nativeCodingUsdByDay,
  rebalanceImports,
  uncoveredUsdByDay,
  type ImportSummary,
} from "../../core/src/import/records.ts";
import {
  MAX_INPUT_CHARS,
  importFailure,
  type ImportFailure,
  type ImportFailureCode,
  type ImportResult,
  type ImportSourceId,
  type ImportSuccess,
  type ImportedDay,
  type ImportedHistory,
  type ImportedModelCost,
} from "../../core/src/import/types.ts";
import {
  parseViberankProfile,
  viberankHandleFrom,
  viberankProfileUrl,
} from "../../core/src/import/viberank.ts";

export {
  IMPORT_OPERATION,
  IMPORT_SOURCES,
  NO_MODEL_DETAIL,
  OTHER_MODELS,
  applyImport,
  importSourceOfProvider,
  isImportRecord,
  isLegacyViberankSpread,
  nativeCodingUsdByDay,
  parseViberankProfile,
  rebalanceImports,
  uncoveredUsdByDay,
  viberankHandleFrom,
  viberankProfileUrl,
};
export type {
  ImportFailure,
  ImportFailureCode,
  ImportResult,
  ImportSourceId,
  ImportSuccess,
  ImportSummary,
  ImportedDay,
  ImportedHistory,
  ImportedModelCost,
};

export interface FetchViberankOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function isViberankHost(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:")
      && (parsed.hostname === "viberank.app" || parsed.hostname === "www.viberank.app");
  } catch {
    return false;
  }
}

/**
 * Fetch and parse a public Viberank profile page using the shared core parser.
 * Accepts a profile URL (`https://www.viberank.app/profile/<handle>`), `@handle`, or bare handle.
 * Only ever fetches `viberankProfileUrl(handle)` — never any caller-supplied host.
 */
export async function fetchViberankProfile(
  handleOrUrl: string,
  opts: FetchViberankOptions = {},
): Promise<ImportResult> {
  const handle = viberankHandleFrom(handleOrUrl);
  if (!handle) {
    return importFailure(
      "not_this_source",
      `Invalid Viberank profile "${handleOrUrl}". Pass a handle (e.g. alice), @handle, or https://www.viberank.app/profile/<handle>.`,
    );
  }
  const url = viberankProfileUrl(handle);
  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 20_000;

  let res: Response;
  try {
    res = await fetchFn(url, {
      headers: {
        "user-agent": "vibetracker (usage import)",
        accept: "text/html,application/json;q=0.9,*/*;q=0.5",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return importFailure("format_changed", `Could not reach ${url}: ${msg}`);
  }

  if (res.url && !isViberankHost(res.url)) {
    return importFailure(
      "not_this_source",
      `Viberank redirected off-site (${res.url}); refusing to read it. Nothing was imported.`,
    );
  }
  if (res.status === 404) {
    return importFailure(
      "profile_not_found",
      `Viberank has no public profile for "${handle}". Check the spelling, or make the profile public.`,
    );
  }
  if (!res.ok) {
    return importFailure(
      "format_changed",
      `Viberank returned HTTP ${res.status} for ${url}. Nothing was imported.`,
    );
  }

  let body: string;
  try {
    body = await res.text();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return importFailure("format_changed", `Failed reading Viberank response: ${msg}`);
  }

  if (body.length > MAX_INPUT_CHARS) {
    return importFailure("not_this_source", "That response is too large to be a Viberank profile.");
  }

  return parseViberankProfile(body, handle);
}

function fmtUsd(value: number): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export interface FormatImportSummaryOptions {
  backupPath?: string | null;
  dryRun?: boolean;
}

/** Format a core `ImportSummary` + warnings as plain, scannable CLI output lines. */
export function formatViberankImportSummary(
  summary: ImportSummary,
  warnings: readonly string[] = [],
  opts: FormatImportSummaryOptions = {},
): string[] {
  const sourceLabel = IMPORT_SOURCES[summary.source].label;
  const target = summary.ref ? `${sourceLabel} (${summary.ref})` : sourceLabel;
  const range = summary.firstDay && summary.lastDay ? `${summary.firstDay} → ${summary.lastDay}` : "no range";
  const verb = opts.dryRun ? "dry run: would import" : "imported";
  const lines: string[] = [
    `${verb} ${target}: ${summary.days} day(s) (${range}) · ${summary.records} record(s)`,
    `  stated: ${fmtUsd(summary.statedUsd)} · counted: ${fmtUsd(summary.countedUsd)} · overlap skipped: ${fmtUsd(summary.overlapUsd)} (${summary.daysFullyCovered} day(s) fully covered by local logs)`,
    `  provenance: provider=${IMPORT_SOURCES[summary.source].provider} · 0 ops · verified=false · re-import replaces`,
  ];
  if (summary.removedPriorImport > 0 || summary.removedLegacySpread > 0) {
    const parts: string[] = [];
    if (summary.removedPriorImport > 0) parts.push(`${summary.removedPriorImport} prior ${summary.source} row(s)`);
    if (summary.removedLegacySpread > 0) parts.push(`${summary.removedLegacySpread} legacy spread row(s)`);
    lines.push(`  ${opts.dryRun ? "would replace" : "replaced"}: ${parts.join(", ")}`);
  }
  if (opts.backupPath) {
    lines.push(`  backup: ${opts.backupPath}`);
  }
  for (const warning of warnings) {
    lines.push(`  warning: ${warning}`);
  }
  return lines;
}
