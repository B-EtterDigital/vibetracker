// CLI `import` subcommand dispatcher for the shared core import sources (`viberank`, `ccusage`).
//
// Supported invocations:
//   vibetracker import viberank <url-or-handle> [--file path] [--dry-run] [--json]
//   vibetracker import --from viberank <url-or-handle> [--file path] [--dry-run] [--json]
//   vibetracker import --from ccusage [path] [--dry-run] [--json]
//
// Viberank writes into the store ONLY through core's `applyImport` (`provider: "viberank"`,
// `quantity: 0`, `verified: false`). `ccusage` validates through core's `parseCcusageExport` for
// matching plain-words errors, writes the user's own local `import-day` rows via
// `ccusageToRecords`, and runs core's `rebalanceImports` so stored imports never double-count.

import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseCcusageExport } from "../../core/src/import/ccusage.ts";
import { readRecords, writeRecords } from "../../core/src/store/jsonl.ts";
import { ingestRecords } from "../../core/src/verify/validate.ts";
import { backupStoreBeforeImport } from "./import-backup.ts";
import { CCUSAGE_PROVIDERS, ccusageToRecords, findCcJson } from "./import-ccusage.ts";
import {
  applyImport,
  fetchViberankProfile,
  formatViberankImportSummary,
  parseViberankProfile,
  rebalanceImports,
  viberankHandleFrom,
  type ImportSourceId,
  type ImportSummary,
} from "./import-viberank.ts";

export const SUPPORTED_IMPORT_SOURCES: readonly ImportSourceId[] = ["viberank", "ccusage"];

const SOURCE_ALIASES: Readonly<Record<string, ImportSourceId>> = {
  viberank: "viberank",
  "viberank.app": "viberank",
  ccusage: "ccusage",
  "cc.json": "ccusage",
};

export interface ParsedImportArgs {
  readonly source: ImportSourceId;
  readonly target?: string;
  readonly filePath?: string;
  readonly ref?: string;
  readonly dryRun: boolean;
  readonly json: boolean;
}

export function normalizeImportSource(raw: string | undefined): ImportSourceId | null {
  if (!raw) return null;
  return SOURCE_ALIASES[raw.trim().toLowerCase()] ?? null;
}

/**
 * Parse `import` arguments when `--from <source>` or `import viberank ...` is used.
 * Returns `null` when argv does not specify `--from` or `viberank` (so legacy `import [cc.json]`
 * and `import midjourney ...` continue untouched), or `{ error }` for an unsupported `--from`.
 */
export function parseImportArgs(argv: readonly string[]): ParsedImportArgs | { error: string } | null {
  const fromIdx = argv.indexOf("--from");
  const hasFromFlag = fromIdx >= 0;
  let rawSource: string | undefined;
  const consumed = new Set<number>([0]);

  if (hasFromFlag) {
    rawSource = argv[fromIdx + 1];
    consumed.add(fromIdx);
    if (fromIdx + 1 < argv.length) consumed.add(fromIdx + 1);
  } else if (argv[1] && !argv[1].startsWith("-") && normalizeImportSource(argv[1]) === "viberank") {
    rawSource = argv[1];
    consumed.add(1);
  }

  if (!hasFromFlag && !rawSource) return null;

  const source = normalizeImportSource(rawSource);
  if (!source) {
    return {
      error: `Unknown import source "${rawSource ?? ""}". Supported sources: ${SUPPORTED_IMPORT_SOURCES.join(", ")}.`,
    };
  }

  const readFlagValue = (name: string): string | undefined => {
    const idx = argv.indexOf(name);
    if (idx >= 0 && idx + 1 < argv.length) {
      consumed.add(idx);
      consumed.add(idx + 1);
      return argv[idx + 1];
    }
    return undefined;
  };

  const filePath = readFlagValue("--file");
  const ref = readFlagValue("--ref");
  const dryRun = argv.includes("--dry-run");
  const json = argv.includes("--json");
  const positionals: string[] = [];
  for (let i = 1; i < argv.length; i += 1) {
    if (consumed.has(i) || argv[i].startsWith("-")) continue;
    positionals.push(argv[i]);
  }

  return {
    source,
    target: positionals[0],
    filePath,
    ref,
    dryRun,
    json,
  };
}

export interface RunImportDeps {
  readonly storePath: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

export interface CcusageImportSummary {
  readonly source: "ccusage";
  readonly records: number;
  readonly tokens: number;
  readonly usd: number;
  readonly rebalanced: number;
}

export interface RunImportOutput {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly lines: string[];
  readonly jsonPayload?: unknown;
  readonly backupPath?: string | null;
  readonly summary?: ImportSummary | CcusageImportSummary;
}

function readLocalFileSafe(path: string, label: string): { ok: true; text: string } | { ok: false; message: string } {
  if (!existsSync(path)) {
    return { ok: false, message: `${label} file not found: ${path}` };
  }
  try {
    return { ok: true, text: readFileSync(path, "utf8") };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `Could not read ${label} file ${path}: ${msg}` };
  }
}

function fmtUsd(value: number): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export async function executeImportCommand(
  args: ParsedImportArgs,
  deps: RunImportDeps,
): Promise<RunImportOutput> {
  const now = deps.now ? deps.now() : new Date();

  if (args.source === "viberank") {
    const filePath = args.filePath;
    if (!filePath && !args.target) {
      return {
        ok: false,
        exitCode: 2,
        lines: ["usage: vibetracker import --from viberank <url-or-handle> [--file path] [--dry-run] [--json]"],
      };
    }

    let parsed;
    if (filePath) {
      const read = readLocalFileSafe(filePath, "Viberank");
      if (!read.ok) return { ok: false, exitCode: 1, lines: [read.message] };
      const hint = args.ref ?? (args.target ? viberankHandleFrom(args.target) ?? args.target : null);
      parsed = parseViberankProfile(read.text, hint);
    } else {
      parsed = await fetchViberankProfile(args.target!, {
        fetchImpl: deps.fetchImpl,
        timeoutMs: deps.timeoutMs,
      });
    }

    if (!parsed.ok) {
      return {
        ok: false,
        exitCode: 1,
        lines: [parsed.message],
        jsonPayload: parsed,
      };
    }

    const existing = readRecords(deps.storePath);
    const applied = applyImport(existing, parsed.history);
    const warnings = [...parsed.warnings];
    let backupPath: string | null = null;
    if (!args.dryRun) {
      const backup = backupStoreBeforeImport(deps.storePath, now);
      backupPath = backup.backupPath;
      if (backup.warning) warnings.push(backup.warning);
      writeRecords(deps.storePath, applied.records);
    } else {
      warnings.push("dry-run mode: ledger was not modified.");
    }

    const lines = formatViberankImportSummary(applied.summary, warnings, { backupPath, dryRun: args.dryRun });
    return {
      ok: true,
      exitCode: 0,
      lines,
      backupPath,
      summary: applied.summary,
      jsonPayload: { ok: true, summary: applied.summary, warnings, backupPath, dryRun: args.dryRun },
    };
  }

  // `ccusage`: validate through core's plain-words parser first, then import local `import-day`
  // rows via `ccusageToRecords` and rebalance stored imports with core's `rebalanceImports`.
  const src = args.filePath ?? args.target ?? findCcJson();
  if (!src || !existsSync(src)) {
    return {
      ok: false,
      exitCode: 1,
      lines: ["cc.json not found. Export it with: npx ccusage daily --json > cc.json"],
    };
  }
  const read = readLocalFileSafe(src, "ccusage");
  if (!read.ok) return { ok: false, exitCode: 1, lines: [read.message] };

  const validated = parseCcusageExport(read.text);
  if (!validated.ok) {
    return {
      ok: false,
      exitCode: 1,
      lines: [validated.message],
      jsonPayload: validated,
    };
  }

  const cc = JSON.parse(read.text) as unknown;
  const recs = ccusageToRecords(cc as never);
  if (!recs.length) {
    return { ok: false, exitCode: 1, lines: [`No usable daily token records in ${src}.`] };
  }

  const existing = readRecords(deps.storePath);
  const kept = existing.filter((r) => !CCUSAGE_PROVIDERS.includes(r.provider));
  const { accepted } = ingestRecords(recs, { untrustedSource: false });
  const rebalanced = rebalanceImports([...kept, ...accepted]);
  const warnings = [...validated.warnings];
  let backupPath: string | null = null;
  if (!args.dryRun) {
    const backup = backupStoreBeforeImport(deps.storePath, now);
    backupPath = backup.backupPath;
    if (backup.warning) warnings.push(backup.warning);
    writeRecords(deps.storePath, rebalanced.records);
  } else {
    warnings.push("dry-run mode: ledger was not modified.");
  }

  const tokens = accepted.reduce((sum, r) => sum + (r.rawAmount || 0), 0);
  const usd = Number(accepted.reduce((sum, r) => sum + (r.usdEst || 0), 0).toFixed(2));
  const verb = args.dryRun ? "dry run: would import" : "imported";
  const lines = [
    `${verb} ccusage (${basename(src)}): ${accepted.length} day·model record(s) · ${(tokens / 1e9).toFixed(2)}B tokens · ${fmtUsd(usd)}`,
  ];
  if (rebalanced.changed > 0) {
    lines.push(`  ${args.dryRun ? "would rebalance" : "rebalanced"}: ${rebalanced.changed} stored import row(s) adjusted to avoid double-counting`);
  }
  if (backupPath) lines.push(`  backup: ${backupPath}`);
  for (const warning of warnings) lines.push(`  warning: ${warning}`);

  const summary: CcusageImportSummary = {
    source: "ccusage",
    records: accepted.length,
    tokens,
    usd,
    rebalanced: rebalanced.changed,
  };
  return {
    ok: true,
    exitCode: 0,
    lines,
    backupPath,
    summary,
    jsonPayload: { ok: true, summary, warnings, backupPath, dryRun: args.dryRun },
  };
}
