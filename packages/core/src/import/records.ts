// ImportedHistory -> the records the rest of VibeTRACKER already understands.
//
// Imported spend is stored under its own provider id, one per source ("viberank"), never under
// the tools it was spent on. That keeps three promises without any other part of the system
// having to know about imports:
//
//   1. It is always labelled. Every rollup and every page sees provider "viberank", so imported
//      history can be named as imported and can never pass for this machine's measured usage.
//   2. It carries no operations (quantity 0), so it cannot move a rank that counts operations.
//   3. It is never counted twice. The same usage can reach a profile twice: once through an
//      external profile and once through this machine's own logs. Only the part of each imported
//      day that the machine's own coding records do not already cover is counted.
//
// What the source stated is kept in `rawAmount` (USD); what is counted is `usdEst`. Because the
// stated amount stays in the record, the counted amount can be worked out again whenever the
// machine's own records change (rebalanceImports), without asking the source again.

import type { NormalizedRecord } from "../schema/record.ts";
import type { ImportSourceId, ImportedHistory } from "./types.ts";

export const IMPORT_SOURCES: Readonly<Record<ImportSourceId, { provider: string; label: string }>> = {
  viberank: { provider: "viberank", label: "Viberank" },
  ccusage: { provider: "ccusage-import", label: "a ccusage export" },
};

export const IMPORT_OPERATION = "import";
/** A day the source lists with a total and no split by model. */
export const NO_MODEL_DETAIL = "(no model detail)";
/** The part of a day's total that the source's own split by model does not account for. */
export const OTHER_MODELS = "(other models)";

const IMPORT_PROVIDERS: ReadonlyMap<string, ImportSourceId> = new Map(
  (Object.entries(IMPORT_SOURCES) as Array<[ImportSourceId, { provider: string }]>).map(([id, source]) => [source.provider, id]),
);

/** The import source a provider id belongs to, or null for a provider that is a real tool. */
export function importSourceOfProvider(provider: string): ImportSourceId | null {
  return IMPORT_PROVIDERS.get(provider) ?? null;
}

export function isImportRecord(record: Pick<NormalizedRecord, "provider">): boolean {
  return IMPORT_PROVIDERS.has(record.provider);
}

/**
 * Rows written by the first Viberank importer. It had per-model totals only and spread each one
 * evenly over the whole active range, under the providers "codex" and "claude-code" (and, before
 * that, under "viberank-history"). Those rows are not history, so an import with real days
 * removes them.
 */
export function isLegacyViberankSpread(record: NormalizedRecord): boolean {
  if (record.provider === "viberank-history") return true;
  return record.operation === IMPORT_OPERATION
    && record.source === "feed_recon"
    && record.category === "coding"
    && record.rawUnit === "usd"
    && record.quantity === 0
    && !isImportRecord(record);
}

const dayOf = (ts: string): string => (typeof ts === "string" ? ts.slice(0, 10) : "");
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/** USD of this machine's own coding records per day. Imports and legacy spread rows are left out. */
export function nativeCodingUsdByDay(records: readonly NormalizedRecord[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const record of records) {
    if (record.category !== "coding" || isImportRecord(record) || isLegacyViberankSpread(record)) continue;
    const usd = record.usdEst;
    if (typeof usd !== "number" || !Number.isFinite(usd) || usd <= 0) continue;
    const day = dayOf(record.ts);
    if (day) out.set(day, (out.get(day) ?? 0) + usd);
  }
  return out;
}

function shiftDay(day: string, by: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + by * 86_400_000).toISOString().slice(0, 10);
}

/**
 * How much of each imported day is new, in USD.
 *
 * A day's own records cover that day first. What is left of them may also cover the day before
 * and the day after: a source that counts days in the person's local time and a machine that
 * stores UTC put the same evening's work on different dates, and without this allowance that
 * work would be counted on both. The allowance can only lower what is counted.
 */
export function uncoveredUsdByDay(
  statedByDay: ReadonlyMap<string, number>,
  nativeByDay: ReadonlyMap<string, number>,
): Map<string, number> {
  const left = new Map<string, number>();   // imported USD still uncovered
  const spare = new Map<string, number>();  // own USD not yet used to cover anything
  const days = [...statedByDay.keys()].sort();
  for (const day of days) {
    const stated = statedByDay.get(day) ?? 0;
    const own = nativeByDay.get(day) ?? 0;
    const covered = Math.min(stated, own);
    left.set(day, stated - covered);
    spare.set(day, own - covered);
  }
  const take = (from: string, need: number): number => {
    const available = spare.has(from) ? spare.get(from)! : (nativeByDay.get(from) ?? 0);
    const used = Math.min(available, need);
    spare.set(from, available - used);
    return used;
  };
  for (const day of days) {
    let need = left.get(day) ?? 0;
    if (need <= 0) continue;
    need -= take(shiftDay(day, -1), need);
    if (need > 0) need -= take(shiftDay(day, 1), need);
    left.set(day, Math.max(0, need));
  }
  return left;
}

export interface ImportSummary {
  source: ImportSourceId;
  ref: string | null;
  days: number;
  firstDay: string | null;
  lastDay: string | null;
  /** What the source lists for those days. */
  statedUsd: number;
  /** What the import adds, after the part this machine's own records already cover is taken out. */
  countedUsd: number;
  /** stated minus counted: already covered here, so not counted again. */
  overlapUsd: number;
  /** Days the machine's own records cover completely; they add nothing. */
  daysFullyCovered: number;
  records: number;
  removedPriorImport: number;
  removedLegacySpread: number;
}

interface StatedPart { model: string; usd: number }

/** A day's stated parts: its models, plus one entry for whatever the split leaves unexplained. */
export function statedParts(day: ImportedHistory["days"][number]): StatedPart[] {
  if (day.usd <= 0) return [];
  const listed = day.models.filter((part) => part.usd > 0);
  const listedSum = listed.reduce((sum, part) => sum + part.usd, 0);
  if (listed.length === 0) return [{ model: NO_MODEL_DETAIL, usd: day.usd }];
  // A split that adds up to more than the day's own total is scaled to the total; the total is
  // the figure the source commits to.
  if (listedSum > day.usd + 0.005) return listed.map((part) => ({ model: part.model, usd: part.usd * (day.usd / listedSum) }));
  const rest = day.usd - listedSum;
  return rest > 0.005 ? [...listed, { model: OTHER_MODELS, usd: rest }] : listed;
}

function importRecord(source: ImportSourceId, ref: string | null, date: string, part: StatedPart, countedUsd: number): NormalizedRecord {
  return {
    ts: `${date}T12:00:00.000Z`,
    provider: IMPORT_SOURCES[source].provider,
    category: "coding",
    operation: IMPORT_OPERATION,
    model: part.model,
    quantity: 0,                 // no operation was observed; an import never adds operations
    unit: "credit",
    rawAmount: round4(part.usd), // what the source states
    rawUnit: "usd",
    usdEst: round4(countedUsd),  // what is counted
    source: "feed_recon",
    confidence: "low",
    verified: false,
    sourceEventId: `${source}:${ref ?? "unknown"}:${date}:${part.model}`,
    ...(ref ? { accountId: ref } : {}),
  };
}

/** Split a day's counted amount over its parts in the parts' own proportions; the sum is exact. */
function countedShares(parts: readonly StatedPart[], counted: number): number[] {
  const stated = parts.reduce((sum, part) => sum + part.usd, 0);
  if (stated <= 0 || counted <= 0) return parts.map(() => 0);
  const shares = parts.map((part) => round4(counted * (part.usd / stated)));
  // Rounding drift goes to the largest part so the day's records add up to `counted`.
  const drift = round4(counted - shares.reduce((sum, share) => sum + share, 0));
  if (drift !== 0) {
    let largest = 0;
    for (let i = 1; i < parts.length; i += 1) if (parts[i].usd > parts[largest].usd) largest = i;
    shares[largest] = round4(Math.max(0, shares[largest] + drift));
  }
  return shares;
}

/**
 * Put an imported history into a set of records. Earlier imports from the same source and the
 * legacy spread rows are replaced, so running it again never stacks.
 */
export function applyImport(
  records: readonly NormalizedRecord[],
  history: ImportedHistory,
): { records: NormalizedRecord[]; summary: ImportSummary } {
  const provider = IMPORT_SOURCES[history.source].provider;
  let removedPriorImport = 0;
  let removedLegacySpread = 0;
  const kept = records.filter((record) => {
    if (record.provider === provider) { removedPriorImport += 1; return false; }
    if (isLegacyViberankSpread(record)) { removedLegacySpread += 1; return false; }
    return true;
  });

  const stated = new Map(history.days.map((day) => [day.date, day.usd]));
  const uncovered = uncoveredUsdByDay(stated, nativeCodingUsdByDay(kept));

  const added: NormalizedRecord[] = [];
  let statedUsd = 0;
  let countedUsd = 0;
  let daysFullyCovered = 0;
  for (const day of history.days) {
    const parts = statedParts(day);
    if (parts.length === 0) continue;
    const counted = Math.min(day.usd, uncovered.get(day.date) ?? day.usd);
    if (counted <= 0.00005) daysFullyCovered += 1;
    const shares = countedShares(parts, counted);
    parts.forEach((part, index) => added.push(importRecord(history.source, history.ref, day.date, part, shares[index])));
    statedUsd += day.usd;
    countedUsd += shares.reduce((sum, share) => sum + share, 0);
  }

  return {
    records: [...kept, ...added],
    summary: {
      source: history.source,
      ref: history.ref,
      days: history.days.length,
      firstDay: history.firstDay,
      lastDay: history.lastDay,
      statedUsd: round4(statedUsd),
      countedUsd: round4(countedUsd),
      overlapUsd: round4(statedUsd - countedUsd),
      daysFullyCovered,
      records: added.length,
      removedPriorImport,
      removedLegacySpread,
    },
  };
}

/**
 * Work out again what each stored import counts, after this machine's own records changed (a
 * sync brought in days an import had filled). Reads the stated amounts kept in the records; the
 * source is not asked again. Returns the same records with only `usdEst` of import rows changed.
 */
export function rebalanceImports(records: readonly NormalizedRecord[]): { records: NormalizedRecord[]; changed: number } {
  const native = nativeCodingUsdByDay(records);
  const rowsBySourceDay = new Map<string, number[]>();
  records.forEach((record, index) => {
    if (!isImportRecord(record)) return;
    const key = `${record.provider}\u0000${dayOf(record.ts)}`;
    const rows = rowsBySourceDay.get(key);
    if (rows) rows.push(index); else rowsBySourceDay.set(key, [index]);
  });
  if (rowsBySourceDay.size === 0) return { records: [...records], changed: 0 };

  const out = [...records];
  let changed = 0;
  // Each source is balanced against the machine's own records on its own; two sources that
  // overlap each other are a question for the import of the second one, not for a rebalance.
  const providers = new Set([...rowsBySourceDay.keys()].map((key) => key.split("\u0000")[0]));
  for (const provider of providers) {
    const stated = new Map<string, number>();
    for (const [key, rows] of rowsBySourceDay) {
      const [rowProvider, day] = key.split("\u0000");
      if (rowProvider !== provider) continue;
      stated.set(day, rows.reduce((sum, index) => sum + Math.max(0, records[index].rawAmount || 0), 0));
    }
    const uncovered = uncoveredUsdByDay(stated, native);
    for (const [day, statedUsd] of stated) {
      const rows = rowsBySourceDay.get(`${provider}\u0000${day}`) ?? [];
      const parts = rows.map((index) => ({ model: records[index].model ?? "", usd: Math.max(0, records[index].rawAmount || 0) }));
      const shares = countedShares(parts, Math.min(statedUsd, uncovered.get(day) ?? statedUsd));
      rows.forEach((index, position) => {
        if (round4(records[index].usdEst ?? 0) === shares[position]) return;
        out[index] = { ...records[index], usdEst: shares[position] };
        changed += 1;
      });
    }
  }
  return { records: out, changed };
}

/** One stored row of an import: what the source states for one model on one day. */
export interface StoredImportRow {
  day: string;
  model: string;
  stated_usd: number;
  stated_tokens: number | null;
}

/**
 * The rows an import is stored as, one per model per day, built from the source's own figures.
 * Tokens are kept per model only when the source gives them per model.
 */
export function storedImportRows(history: ImportedHistory): StoredImportRow[] {
  const rows: StoredImportRow[] = [];
  for (const day of history.days) {
    const tokensByModel = new Map(day.models.map((part) => [part.model, part.tokens ?? null]));
    for (const part of statedParts(day)) {
      rows.push({ day: day.date, model: part.model, stated_usd: round4(part.usd), stated_tokens: tokensByModel.get(part.model) ?? null });
    }
  }
  return rows;
}

/** Split an amount counted for a day over that day's stored rows, in their own proportions. */
export function splitCounted(parts: ReadonlyArray<{ model: string; usd: number }>, counted: number): number[] {
  return countedShares(parts, counted);
}
