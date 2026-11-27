// Unified external usage importer barrel, summary formatter, and CLI runner.
// Supports:
//   vibetracker import --from viberank <url-or-handle> [--file path]
//   vibetracker import viberank <url-or-handle> [--file path]
//   vibetracker import --from ccusage [path]
//   vibetracker import --from tokscale <path>
//   vibetracker import --from wakatime <path>
//   vibetracker import --from codestats <user-or-url> [--file path]
//   vibetracker import --from csv <path> [--ref name]
//   vibetracker import --from json <path> [--ref name]
//   vibetracker import --from clauderank <url-or-handle> [--file path]
//   vibetracker import --from vibecodingstats <url-or-handle> [--file path]

import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseCcusageExport } from "../../../core/src/import/ccusage.ts";
import { readRecords, writeRecords } from "../../../core/src/store/jsonl.ts";
import { ingestRecords } from "../../../core/src/verify/validate.ts";
import { CCUSAGE_PROVIDERS, ccusageToRecords, findCcJson } from "../import-ccusage.ts";
import {
  applyImport,
  fetchViberankProfile,
  formatViberankImportSummary,
  parseViberankProfile,
  viberankHandleFrom,
  type ImportSummary,
} from "../import-viberank.ts";
import { backupStoreBeforeImport } from "./backup.ts";
import {
  codestatsHandleFrom,
  codestatsProfileUrl,
  fetchCodeStatsProfile,
  parseCodeStatsProfile,
} from "./codestats.ts";
import { parseGenericCsv, parseGenericJson } from "./generic.ts";
import {
  fetchHonestSourceProfile,
  parseClaudeRank,
  parseHonestSourcePayload,
  parseVibeCodingStats,
  resolveHonestSourceTarget,
  type HonestRemoteSourceId,
} from "./honest-sources.ts";
import { parseTokscaleExport } from "./tokscale.ts";
import {
  EXTERNAL_IMPORT_OPERATION,
  EXTERNAL_IMPORT_SOURCES,
  applyExternalImport,
  externalSourceMetaOfProvider,
  importFailure,
  isAnyImportRecord,
  isExternalImportProvider,
  isExternalImportRecord,
  rebalanceAllImports,
  trueNativeCodingUsdByDay,
  type CliImportSourceId,
  type ExternalImportRow,
  type ExternalImportSummary,
  type ExternalMetricKind,
  type ExternalParseResult,
  type ExternalParsedHistory,
  type ExternalSourceId,
  type ExternalSourceMeta,
} from "./types.ts";
import { parseWakaTimeExport } from "./wakatime.ts";

export {
  EXTERNAL_IMPORT_OPERATION,
  EXTERNAL_IMPORT_SOURCES,
  applyExternalImport,
  backupStoreBeforeImport,
  codestatsHandleFrom,
  codestatsProfileUrl,
  externalSourceMetaOfProvider,
  fetchCodeStatsProfile,
  fetchHonestSourceProfile,
  isAnyImportRecord,
  isExternalImportProvider,
  isExternalImportRecord,
  parseClaudeRank,
  parseCodeStatsProfile,
  parseGenericCsv,
  parseGenericJson,
  parseHonestSourcePayload,
  parseTokscaleExport,
  parseVibeCodingStats,
  parseWakaTimeExport,
  rebalanceAllImports,
  resolveHonestSourceTarget,
  trueNativeCodingUsdByDay,
};
export type {
  CliImportSourceId,
  ExternalImportRow,
  ExternalImportSummary,
  ExternalMetricKind,
  ExternalParseResult,
  ExternalParsedHistory,
  ExternalSourceId,
  ExternalSourceMeta,
  HonestRemoteSourceId,
};

export const SUPPORTED_IMPORT_SOURCES: readonly CliImportSourceId[] = [
  "viberank",
  "ccusage",
  "tokscale",
  "wakatime",
  "codestats",
  "csv",
  "json",
  "clauderank",
  "vibecodingstats",
];

function fmtUsd(value: number): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h.toLocaleString("en-US")}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

export function formatExternalImportSummary(
  summary: ExternalImportSummary,
  warnings: readonly string[] = [],
  opts: { backupPath?: string | null } = {},
): string[] {
  const target = summary.ref ? `${summary.label} (${summary.ref})` : summary.label;
  const range = summary.firstDay && summary.lastDay ? `${summary.firstDay} → ${summary.lastDay}` : "no range";
  const lines: string[] = [
    `imported ${target}: ${summary.days} day(s) (${range}) · ${summary.records} record(s)`,
  ];
  if (summary.metricKind === "usd") {
    lines.push(
      `  stated: ${fmtUsd(summary.statedUsd)} · counted: ${fmtUsd(summary.countedUsd)} · overlap skipped: ${fmtUsd(summary.overlapUsd)} (${summary.daysFullyCovered} day(s) fully covered)`,
    );
  } else if (summary.metricKind === "seconds") {
    lines.push(
      `  coding time: ${fmtDuration(summary.totalSeconds)} (${summary.totalSeconds.toLocaleString("en-US")}s) · no USD fabricated`,
    );
  } else {
    lines.push(
      `  coding XP: ${summary.totalXp.toLocaleString("en-US")} XP · no USD fabricated`,
    );
  }
  lines.push(`  provenance: provider=${summary.provider} · 0 ops · verified=false · re-import replaces`);
  if (summary.removedPriorImport > 0) {
    lines.push(`  replaced: ${summary.removedPriorImport} prior ${summary.provider} row(s)`);
  }
  if (summary.rejected > 0) {
    lines.push(`  rejected: ${summary.rejected} invalid record(s) skipped by ingest boundary`);
  }
  if (opts.backupPath) {
    lines.push(`  backup: ${opts.backupPath}`);
  }
  for (const warning of warnings) {
    lines.push(`  warning: ${warning}`);
  }
  return lines;
}

export interface ParsedImportArgs {
  readonly source: CliImportSourceId;
  readonly target?: string;
  readonly filePath?: string;
  readonly ref?: string;
  readonly dryRun: boolean;
  readonly json: boolean;
}

const SOURCE_ALIASES: Readonly<Record<string, CliImportSourceId>> = {
  viberank: "viberank",
  "viberank.app": "viberank",
  ccusage: "ccusage",
  "cc.json": "ccusage",
  tokscale: "tokscale",
  wakatime: "wakatime",
  codestats: "codestats",
  "code-stats": "codestats",
  "code::stats": "codestats",
  csv: "csv",
  json: "json",
  clauderank: "clauderank",
  "claude-rank": "clauderank",
  vibecodingstats: "vibecodingstats",
  "vibe-coding-stats": "vibecodingstats",
};

export function normalizeImportSource(raw: string | undefined): CliImportSourceId | null {
  if (!raw) return null;
  return SOURCE_ALIASES[raw.trim().toLowerCase()] ?? null;
}

/**
 * Parse `import` subcommand arguments when `--from <source>` OR `import viberank ...` is used.
 * Returns `null` when argv does not specify a recognized source (e.g. legacy `import [cc.json]`
 * or `import midjourney ...`), or `{ error }` when `--from` is given with an unknown source.
 */
export function parseImportArgs(argv: readonly string[]): ParsedImportArgs | { error: string } | null {
  const fromIdx = argv.indexOf("--from");
  const hasFromFlag = fromIdx >= 0;
  let rawSource: string | undefined;
  let consumedIndices = new Set<number>([0]);

  if (hasFromFlag) {
    rawSource = argv[fromIdx + 1];
    consumedIndices.add(fromIdx);
    if (fromIdx + 1 < argv.length) consumedIndices.add(fromIdx + 1);
  } else if (argv[1] && !argv[1].startsWith("-")) {
    const positionalSource = normalizeImportSource(argv[1]);
    if (positionalSource && positionalSource !== "ccusage" && positionalSource !== "json" && positionalSource !== "csv") {
      rawSource = argv[1];
      consumedIndices.add(1);
    } else if (positionalSource === "viberank") {
      rawSource = "viberank";
      consumedIndices.add(1);
    }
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
      consumedIndices.add(idx);
      consumedIndices.add(idx + 1);
      return argv[idx + 1];
    }
    return undefined;
  };

  const filePath = readFlagValue("--file");
  const ref = readFlagValue("--ref");
  const dryRun = argv.includes("--dry-run");
  const json = argv.includes("--json");
  // Ignore boolean flags when locating the positional target.
  const positionals: string[] = [];
  for (let i = 1; i < argv.length; i += 1) {
    if (consumedIndices.has(i)) continue;
    if (argv[i].startsWith("-")) continue;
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

export interface RunImportOutput {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly lines: string[];
  readonly jsonPayload?: unknown;
  readonly backupPath?: string | null;
  readonly summary?: ImportSummary | ExternalImportSummary | { source: "ccusage"; records: number; tokens: number; usd: number; rebalanced: number };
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

export async function executeImportCommand(
  args: ParsedImportArgs,
  deps: RunImportDeps,
): Promise<RunImportOutput> {
  const now = deps.now ? deps.now() : new Date();

  // ---- 1. Viberank (shared core importer) ----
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

    const lines = formatViberankImportSummary(applied.summary, warnings, { backupPath });
    return {
      ok: true,
      exitCode: 0,
      lines,
      backupPath,
      summary: applied.summary,
      jsonPayload: { ok: true, summary: applied.summary, warnings, backupPath, dryRun: args.dryRun },
    };
  }

  // ---- 2. ccusage (`cc.json` -> native coding-agent aggregates + rebalance imports) ----
  if (args.source === "ccusage") {
    const src = args.filePath ?? args.target ?? findCcJson();
    if (!src || !existsSync(src)) {
      return {
        ok: false,
        exitCode: 1,
        lines: ["cc.json not found. Export it with ccusage, then run: vibetracker import --from ccusage <path/to/cc.json>"],
      };
    }
    const read = readLocalFileSafe(src, "ccusage");
    if (!read.ok) return { ok: false, exitCode: 1, lines: [read.message] };
    // Validate with core's plain-words parser first (catches monthly/sessions/empty/bad JSON cleanly),
    // then import via `ccusageToRecords` so local `import-day` rows remain replaceable by full-log sync.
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
    const rebalanced = rebalanceAllImports([...kept, ...accepted]);
    let backupPath: string | null = null;
    const warnings: string[] = [...validated.warnings];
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
    const lines = [
      `imported ccusage (${basename(src)}): ${accepted.length} day·model record(s) · ${(tokens / 1e9).toFixed(2)}B tokens · ${fmtUsd(usd)}`,
    ];
    if (rebalanced.changed > 0) {
      lines.push(`  rebalanced: ${rebalanced.changed} stored external import row(s) adjusted to avoid double-counting`);
    }
    if (backupPath) lines.push(`  backup: ${backupPath}`);
    for (const warning of warnings) lines.push(`  warning: ${warning}`);
    const summary = { source: "ccusage" as const, records: accepted.length, tokens, usd, rebalanced: rebalanced.changed };
    return {
      ok: true,
      exitCode: 0,
      lines,
      backupPath,
      summary,
      jsonPayload: { ok: true, summary, warnings, backupPath, dryRun: args.dryRun },
    };
  }

  // ---- 3. External importers (tokscale, wakatime, codestats, csv, json, clauderank, vibecodingstats) ----
  let parsed: ExternalParseResult;

  if (args.source === "tokscale" || args.source === "wakatime" || args.source === "csv" || args.source === "json") {
    const filePath = args.filePath ?? args.target;
    if (!filePath) {
      return {
        ok: false,
        exitCode: 2,
        lines: [`usage: vibetracker import --from ${args.source} <path> [--ref name] [--dry-run] [--json]`],
      };
    }
    const read = readLocalFileSafe(filePath, EXTERNAL_IMPORT_SOURCES[args.source].label);
    if (!read.ok) return { ok: false, exitCode: 1, lines: [read.message] };
    const ref = args.ref ?? basename(filePath);
    if (args.source === "tokscale") parsed = parseTokscaleExport(read.text, ref);
    else if (args.source === "wakatime") parsed = parseWakaTimeExport(read.text, ref);
    else if (args.source === "csv") parsed = parseGenericCsv(read.text, ref);
    else parsed = parseGenericJson(read.text, ref);
  } else if (args.source === "codestats") {
    const filePath = args.filePath ?? (args.target && existsSync(args.target) ? args.target : undefined);
    if (filePath) {
      const read = readLocalFileSafe(filePath, "Code::Stats");
      if (!read.ok) return { ok: false, exitCode: 1, lines: [read.message] };
      parsed = parseCodeStatsProfile(read.text, args.ref ?? null);
    } else if (args.target) {
      parsed = await fetchCodeStatsProfile(args.target, {
        fetchImpl: deps.fetchImpl,
        timeoutMs: deps.timeoutMs,
      });
    } else {
      return {
        ok: false,
        exitCode: 2,
        lines: ["usage: vibetracker import --from codestats <username-or-url> [--file path] [--dry-run] [--json]"],
      };
    }
  } else {
    // clauderank | vibecodingstats
    const remoteSource: HonestRemoteSourceId = args.source;
    const filePath = args.filePath ?? (args.target && existsSync(args.target) ? args.target : undefined);
    if (filePath) {
      const read = readLocalFileSafe(filePath, EXTERNAL_IMPORT_SOURCES[remoteSource].label);
      if (!read.ok) return { ok: false, exitCode: 1, lines: [read.message] };
      parsed = parseHonestSourcePayload(remoteSource, read.text, args.ref ?? basename(filePath));
    } else if (args.target) {
      parsed = await fetchHonestSourceProfile(remoteSource, args.target, {
        fetchImpl: deps.fetchImpl,
        timeoutMs: deps.timeoutMs,
      });
    } else {
      return {
        ok: false,
        exitCode: 2,
        lines: [`usage: vibetracker import --from ${remoteSource} <url-or-handle> [--file path] [--dry-run] [--json]`],
      };
    }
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
  const applied = applyExternalImport(existing, parsed.history);
  // Only rebalance stored core/other imports when replacing a prior import from this provider
  // could have freed up previously covered days; fresh imports already deduct existing coverage.
  const balanced = parsed.history.metricKind === "usd" && applied.summary.removedPriorImport > 0
    ? rebalanceAllImports(applied.records)
    : { records: applied.records, changed: 0, externalChanged: 0, coreChanged: 0 };

  const warnings = [...parsed.history.warnings];
  let backupPath: string | null = null;
  if (!args.dryRun) {
    const backup = backupStoreBeforeImport(deps.storePath, now);
    backupPath = backup.backupPath;
    if (backup.warning) warnings.push(backup.warning);
    writeRecords(deps.storePath, balanced.records);
  } else {
    warnings.push("dry-run mode: ledger was not modified.");
  }

  const lines = formatExternalImportSummary(applied.summary, warnings, { backupPath });
  if (balanced.coreChanged > 0) {
    lines.push(`  rebalanced: ${balanced.coreChanged} stored Viberank row(s) adjusted for overlap`);
  }
  return {
    ok: true,
    exitCode: 0,
    lines,
    backupPath,
    summary: applied.summary,
    jsonPayload: {
      ok: true,
      summary: applied.summary,
      warnings,
      backupPath,
      rebalanced: balanced.changed,
      dryRun: args.dryRun,
    },
  };
}

export { importFailure };
