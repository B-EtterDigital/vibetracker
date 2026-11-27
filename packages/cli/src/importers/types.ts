// Shared contract & zero-double-count record engine for CLI external usage importers.
//
// Design invariants:
//   1. Provenance: every external import uses its own provider id (e.g. "tokscale", "wakatime",
//      "codestats", "csv-import", "json-import", "clauderank", "vibecodingstats") and
//      `operation: "import-external"`, `source: "feed_recon"`, `confidence: "low"`, `verified: false`.
//   2. Zero op spoofing: every imported row carries `quantity: 0` and uses `unit: "credit"` or
//      `unit: "second"` (never `unit: "token"`), so neither core `aggregate` nor CLI `metrics`
//      ever credits an imported row with operations.
//   3. Zero double-counting: coding USD imports deduplicate against local coding records (and
//      against any already-stored imported USD rows) via core's ±1-day `uncoveredUsdByDay`
//      allowance, and `rebalanceAllImports` recalculates both external imports and core Viberank
//      imports whenever local logs change — without ever touching `packages/core/**` or letting
//      core's `isLegacyViberankSpread` remove valid external imports.

import {
  NO_MODEL_DETAIL,
  isImportRecord,
  isLegacyViberankSpread,
  rebalanceImports,
  splitCounted,
  uncoveredUsdByDay,
} from "../../../core/src/import/records.ts";
import {
  importFailure,
  type ImportFailure,
} from "../../../core/src/import/types.ts";
import type { Category, NormalizedRecord } from "../../../core/src/schema/record.ts";
import { ingestRecords } from "../../../core/src/verify/validate.ts";

export const EXTERNAL_IMPORT_OPERATION = "import-external";

export type ExternalSourceId =
  | "tokscale"
  | "wakatime"
  | "codestats"
  | "csv"
  | "json"
  | "clauderank"
  | "vibecodingstats";

export type CliImportSourceId = "viberank" | "ccusage" | ExternalSourceId;

export type ExternalMetricKind = "usd" | "seconds" | "xp";

export interface ExternalSourceMeta {
  readonly id: ExternalSourceId;
  readonly provider: string;
  readonly label: string;
  readonly metricKind: ExternalMetricKind;
}

export const EXTERNAL_IMPORT_SOURCES: Readonly<Record<ExternalSourceId, ExternalSourceMeta>> = {
  tokscale: { id: "tokscale", provider: "tokscale", label: "Tokscale", metricKind: "usd" },
  wakatime: { id: "wakatime", provider: "wakatime", label: "WakaTime", metricKind: "seconds" },
  codestats: { id: "codestats", provider: "codestats", label: "Code::Stats", metricKind: "xp" },
  csv: { id: "csv", provider: "csv-import", label: "CSV Import", metricKind: "usd" },
  json: { id: "json", provider: "json-import", label: "JSON Import", metricKind: "usd" },
  clauderank: { id: "clauderank", provider: "clauderank", label: "ClaudeRank", metricKind: "usd" },
  vibecodingstats: { id: "vibecodingstats", provider: "vibecodingstats", label: "VibeCodingStats", metricKind: "usd" },
};

const EXTERNAL_PROVIDER_MAP: ReadonlyMap<string, ExternalSourceMeta> = new Map(
  Object.values(EXTERNAL_IMPORT_SOURCES).map((meta) => [meta.provider, meta]),
);

export function externalSourceMetaOfProvider(provider: string): ExternalSourceMeta | null {
  return EXTERNAL_PROVIDER_MAP.get(provider) ?? null;
}

export function isExternalImportProvider(provider: string): boolean {
  return EXTERNAL_PROVIDER_MAP.has(provider);
}

export function isExternalImportRecord(record: Pick<NormalizedRecord, "provider" | "operation">): boolean {
  return record.operation === EXTERNAL_IMPORT_OPERATION && EXTERNAL_PROVIDER_MAP.has(record.provider);
}

export function isAnyImportRecord(record: Pick<NormalizedRecord, "provider" | "operation">): boolean {
  return isImportRecord(record) || isExternalImportRecord(record);
}

export interface ExternalImportRow {
  readonly date: string; // YYYY-MM-DD
  readonly category: Category;
  readonly model: string;
  readonly usd?: number;
  readonly seconds?: number;
  readonly xp?: number;
}

export interface ExternalParsedHistory {
  readonly source: ExternalSourceId;
  readonly ref: string | null;
  readonly metricKind: ExternalMetricKind;
  readonly rows: ExternalImportRow[];
  readonly firstDay: string | null;
  readonly lastDay: string | null;
  readonly warnings: string[];
}

export type ExternalParseResult =
  | { readonly ok: true; readonly history: ExternalParsedHistory }
  | ImportFailure;

export interface ExternalImportSummary {
  readonly source: ExternalSourceId;
  readonly provider: string;
  readonly label: string;
  readonly ref: string | null;
  readonly metricKind: ExternalMetricKind;
  readonly days: number;
  readonly firstDay: string | null;
  readonly lastDay: string | null;
  readonly statedUsd: number;
  readonly countedUsd: number;
  readonly overlapUsd: number;
  readonly daysFullyCovered: number;
  readonly totalSeconds: number;
  readonly totalXp: number;
  readonly records: number;
  readonly rejected: number;
  readonly removedPriorImport: number;
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;
const dayOf = (ts: string): string => (typeof ts === "string" ? ts.slice(0, 10) : "");

/** True native coding USD per day on this machine (excludes core imports, external imports, and legacy spread). */
export function trueNativeCodingUsdByDay(records: readonly NormalizedRecord[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const record of records) {
    if (record.category !== "coding" || isAnyImportRecord(record) || isLegacyViberankSpread(record)) continue;
    const usd = record.usdEst;
    if (typeof usd !== "number" || !Number.isFinite(usd) || usd <= 0) continue;
    const day = dayOf(record.ts);
    if (day) out.set(day, (out.get(day) ?? 0) + usd);
  }
  return out;
}

/** All already-counted coding USD per day (native logs + already-stored core/external imports, excluding legacy spread). */
function coveredCodingUsdByDay(records: readonly NormalizedRecord[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const record of records) {
    if (record.category !== "coding" || isLegacyViberankSpread(record)) continue;
    const usd = record.usdEst;
    if (typeof usd !== "number" || !Number.isFinite(usd) || usd <= 0) continue;
    const day = dayOf(record.ts);
    if (day) out.set(day, (out.get(day) ?? 0) + usd);
  }
  return out;
}

export function applyExternalImport(
  existing: readonly NormalizedRecord[],
  history: ExternalParsedHistory,
): { records: NormalizedRecord[]; summary: ExternalImportSummary } {
  const meta = EXTERNAL_IMPORT_SOURCES[history.source];
  let removedPriorImport = 0;
  const kept = existing.filter((record) => {
    if (record.provider === meta.provider && record.operation === EXTERNAL_IMPORT_OPERATION) {
      removedPriorImport += 1;
      return false;
    }
    return true;
  });

  const candidateRecords: NormalizedRecord[] = [];
  let statedUsd = 0;
  let countedUsd = 0;
  let daysFullyCovered = 0;
  let totalSeconds = 0;
  let totalXp = 0;
  const distinctDays = new Set<string>();

  if (history.metricKind === "usd") {
    // Separate coding USD rows (deduped against covered coding USD) from non-coding USD rows.
    const codingByDay = new Map<string, ExternalImportRow[]>();
    const nonCodingRows: ExternalImportRow[] = [];
    for (const row of history.rows) {
      const usd = row.usd ?? 0;
      if (!Number.isFinite(usd) || usd <= 0) continue;
      distinctDays.add(row.date);
      if (row.category === "coding") {
        const list = codingByDay.get(row.date);
        if (list) list.push(row);
        else codingByDay.set(row.date, [row]);
      } else {
        nonCodingRows.push(row);
      }
    }

    const statedByDay = new Map<string, number>();
    for (const [day, rows] of codingByDay) {
      statedByDay.set(day, rows.reduce((sum, r) => sum + (r.usd ?? 0), 0));
    }
    const uncovered = uncoveredUsdByDay(statedByDay, coveredCodingUsdByDay(kept));

    for (const day of [...codingByDay.keys()].sort()) {
      const rows = codingByDay.get(day)!;
      const dayStated = statedByDay.get(day) ?? 0;
      const dayCounted = Math.min(dayStated, uncovered.get(day) ?? dayStated);
      if (dayCounted <= 0.00005) daysFullyCovered += 1;
      const shares = splitCounted(rows.map((r) => ({ model: r.model || NO_MODEL_DETAIL, usd: r.usd ?? 0 })), dayCounted);
      rows.forEach((row, index) => {
        const rowUsd = round4(row.usd ?? 0);
        const counted = shares[index];
        statedUsd += rowUsd;
        countedUsd += counted;
        candidateRecords.push({
          ts: `${row.date}T12:00:00.000Z`,
          provider: meta.provider,
          category: "coding",
          operation: EXTERNAL_IMPORT_OPERATION,
          model: row.model || NO_MODEL_DETAIL,
          quantity: 0,
          unit: "credit",
          rawAmount: rowUsd,
          rawUnit: "usd",
          usdEst: counted,
          source: "feed_recon",
          confidence: "low",
          verified: false,
          sourceEventId: `${history.source}:${history.ref ?? "file"}:${row.date}:coding:${row.model || NO_MODEL_DETAIL}`,
          ...(history.ref ? { accountId: history.ref } : {}),
        });
      });
    }

    for (const row of nonCodingRows) {
      const rowUsd = round4(row.usd ?? 0);
      statedUsd += rowUsd;
      countedUsd += rowUsd;
      candidateRecords.push({
        ts: `${row.date}T12:00:00.000Z`,
        provider: meta.provider,
        category: row.category,
        operation: EXTERNAL_IMPORT_OPERATION,
        model: row.model || NO_MODEL_DETAIL,
        quantity: 0,
        unit: "credit",
        rawAmount: rowUsd,
        rawUnit: "usd",
        usdEst: rowUsd,
        source: "feed_recon",
        confidence: "low",
        verified: false,
        sourceEventId: `${history.source}:${history.ref ?? "file"}:${row.date}:${row.category}:${row.model || NO_MODEL_DETAIL}`,
        ...(history.ref ? { accountId: history.ref } : {}),
      });
    }
  } else if (history.metricKind === "seconds") {
    for (const row of history.rows) {
      const seconds = Math.round(row.seconds ?? 0);
      if (!Number.isFinite(seconds) || seconds <= 0) continue;
      distinctDays.add(row.date);
      totalSeconds += seconds;
      candidateRecords.push({
        ts: `${row.date}T12:00:00.000Z`,
        provider: meta.provider,
        category: row.category,
        operation: EXTERNAL_IMPORT_OPERATION,
        model: row.model || "(all languages)",
        quantity: 0,
        unit: "second",
        rawAmount: seconds,
        rawUnit: "seconds",
        source: "feed_recon",
        confidence: "low",
        verified: false,
        sourceEventId: `${history.source}:${history.ref ?? "file"}:${row.date}:${row.model || "all"}`,
        ...(history.ref ? { accountId: history.ref } : {}),
      });
    }
  } else {
    for (const row of history.rows) {
      const xp = Math.round(row.xp ?? 0);
      if (!Number.isFinite(xp) || xp <= 0) continue;
      distinctDays.add(row.date);
      totalXp += xp;
      candidateRecords.push({
        ts: `${row.date}T12:00:00.000Z`,
        provider: meta.provider,
        category: row.category,
        operation: EXTERNAL_IMPORT_OPERATION,
        model: row.model || "(daily xp)",
        quantity: 0,
        unit: "credit",
        rawAmount: xp,
        rawUnit: "xp",
        source: "feed_recon",
        confidence: "low",
        verified: false,
        sourceEventId: `${history.source}:${history.ref ?? "file"}:${row.date}:${row.model || "xp"}`,
        ...(history.ref ? { accountId: history.ref } : {}),
      });
    }
  }

  const { accepted, rejected } = ingestRecords(candidateRecords, { untrustedSource: true });
  return {
    records: [...kept, ...accepted],
    summary: {
      source: history.source,
      provider: meta.provider,
      label: meta.label,
      ref: history.ref,
      metricKind: history.metricKind,
      days: distinctDays.size,
      firstDay: history.firstDay,
      lastDay: history.lastDay,
      statedUsd: round4(statedUsd),
      countedUsd: round4(countedUsd),
      overlapUsd: round4(Math.max(0, statedUsd - countedUsd)),
      daysFullyCovered,
      totalSeconds,
      totalXp,
      records: accepted.length,
      rejected: rejected.length,
      removedPriorImport,
    },
  };
}

/**
 * Rebalance ALL stored coding USD imports (both CLI external imports like `tokscale`/`csv-import`
 * and core imports like `viberank`) whenever local coding logs change. Pure, deterministic,
 * idempotent, and guarantees zero double-counting across local logs + multiple external sources.
 */
export function rebalanceAllImports(records: readonly NormalizedRecord[]): {
  records: NormalizedRecord[];
  changed: number;
  externalChanged: number;
  coreChanged: number;
} {
  const out = [...records];
  const covered = trueNativeCodingUsdByDay(out);

  // Step 1: rebalance external coding USD imports in deterministic provider order.
  const rowsByProviderDay = new Map<string, Map<string, number[]>>();
  out.forEach((record, index) => {
    if (!isExternalImportRecord(record) || record.category !== "coding" || record.rawUnit !== "usd") return;
    const day = dayOf(record.ts);
    if (!day) return;
    let byDay = rowsByProviderDay.get(record.provider);
    if (!byDay) {
      byDay = new Map<string, number[]>();
      rowsByProviderDay.set(record.provider, byDay);
    }
    const list = byDay.get(day);
    if (list) list.push(index);
    else byDay.set(day, [index]);
  });

  let externalChanged = 0;
  for (const provider of [...rowsByProviderDay.keys()].sort()) {
    const byDay = rowsByProviderDay.get(provider)!;
    const stated = new Map<string, number>();
    for (const [day, indices] of byDay) {
      stated.set(day, indices.reduce((sum, idx) => sum + Math.max(0, out[idx].rawAmount || 0), 0));
    }
    const uncovered = uncoveredUsdByDay(stated, covered);
    for (const [day, statedUsd] of stated) {
      const indices = byDay.get(day) ?? [];
      const parts = indices.map((idx) => ({ model: out[idx].model ?? "", usd: Math.max(0, out[idx].rawAmount || 0) }));
      const dayCounted = Math.min(statedUsd, uncovered.get(day) ?? statedUsd);
      const shares = splitCounted(parts, dayCounted);
      let addedDayUsd = 0;
      indices.forEach((idx, pos) => {
        addedDayUsd += shares[pos];
        if (round4(out[idx].usdEst ?? 0) === shares[pos]) return;
        out[idx] = { ...out[idx], usdEst: shares[pos] };
        externalChanged += 1;
      });
      if (addedDayUsd > 0) {
        covered.set(day, (covered.get(day) ?? 0) + addedDayUsd);
      }
    }
  }

  // Step 2: delegate core `viberank` rebalancing to `packages/core/src/import/records.ts`.
  const coreResult = rebalanceImports(out);
  return {
    records: coreResult.records,
    changed: externalChanged + coreResult.changed,
    externalChanged,
    coreChanged: coreResult.changed,
  };
}

export { importFailure };
