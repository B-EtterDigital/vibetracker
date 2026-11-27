// Pure parser for WakaTime JSON exports:
//   1. WakaTime Summaries API (`/api/v1/users/current/summaries`):
//      `{ data: [{ range: { date: "YYYY-MM-DD" }, grand_total: { total_seconds }, languages?, editors? }] }`
//   2. WakaTime Account Data Dump (`wakatime-*.json`):
//      `{ user?: { username }, days: [{ date: "YYYY-MM-DD", grand_total?: { total_seconds }, languages?, editors? }] }`
//
// WakaTime tracks coding time (seconds), never API spend — so this importer records real
// seconds (`rawUnit: "seconds"`, `unit: "second"`, `quantity: 0`) and NEVER fabricates USD.

import {
  MAX_IMPORT_DAYS,
  MAX_INPUT_CHARS,
  MAX_MODELS_PER_DAY,
  cleanModelName,
  importFailure,
  isAmount,
  isIsoDay,
} from "../../../core/src/import/types.ts";
import type { ExternalImportRow, ExternalParseResult } from "./types.ts";

const ALL_LANGUAGES = "(all languages)";
const OTHER_LANGUAGES = "(other languages)";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readSeconds(obj: Record<string, unknown> | null): number | null {
  if (!obj) return null;
  for (const key of ["total_seconds", "seconds"]) {
    if (isAmount(obj[key])) return obj[key];
  }
  return null;
}

interface LangPart {
  name: string;
  seconds: number;
}

function readBreakdown(raw: unknown): LangPart[] {
  if (!Array.isArray(raw)) return [];
  const merged = new Map<string, number>();
  for (const item of raw.slice(0, MAX_MODELS_PER_DAY)) {
    const obj = asRecord(item);
    if (!obj) continue;
    const name = cleanModelName(obj.name);
    const seconds = readSeconds(obj);
    if (!name || seconds === null || seconds <= 0) continue;
    merged.set(name, (merged.get(name) ?? 0) + seconds);
  }
  return [...merged.entries()]
    .map(([name, seconds]) => ({ name, seconds }))
    .sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name));
}

function dayDateFrom(row: Record<string, unknown>): string | null {
  const range = asRecord(row.range);
  const candidate = typeof row.date === "string"
    ? row.date.trim().slice(0, 10)
    : typeof range?.date === "string"
      ? range.date.trim().slice(0, 10)
      : null;
  return candidate && isIsoDay(candidate) ? candidate : null;
}

export function parseWakaTimeExport(input: string, ref?: string | null): ExternalParseResult {
  const text = input ?? "";
  if (!text.trim()) {
    return importFailure("empty_input", "WakaTime export file is empty.");
  }
  if (text.length > MAX_INPUT_CHARS) {
    return importFailure("not_this_source", "That file is too large to be a WakaTime JSON export.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return importFailure("not_this_source", `Not valid JSON for WakaTime import: ${msg}`);
  }

  const root = asRecord(parsed);
  if (!root) {
    return importFailure("not_this_source", "Expected a WakaTime JSON object with `data` (Summaries API) or `days` (Account Export).");
  }

  const rawDays = Array.isArray(root.data)
    ? root.data
    : Array.isArray(root.days)
      ? root.days
      : null;

  if (!rawDays) {
    return importFailure(
      "not_this_source",
      "This JSON does not look like a WakaTime export (missing `data` or `days` array).",
    );
  }

  const warnings: string[] = [];
  if (rawDays.length > MAX_IMPORT_DAYS) {
    warnings.push(`Only the first ${MAX_IMPORT_DAYS} days were read.`);
  }

  const byDate = new Map<string, ExternalImportRow[]>();
  let skipped = 0;

  for (const item of rawDays.slice(0, MAX_IMPORT_DAYS)) {
    const row = asRecord(item);
    const date = row ? dayDateFrom(row) : null;
    if (!row || !date) {
      skipped += 1;
      continue;
    }

    const grandTotal = asRecord(row.grand_total);
    const langs = readBreakdown(row.languages);
    const editors = langs.length === 0 ? readBreakdown(row.editors) : [];
    const parts = langs.length > 0 ? langs : editors;
    const partsSum = parts.reduce((sum, p) => sum + p.seconds, 0);
    const totalSec = readSeconds(grandTotal) ?? readSeconds(row) ?? (partsSum > 0 ? partsSum : null);

    if (totalSec === null) {
      skipped += 1;
      continue;
    }
    if (totalSec < 1) continue; // zero-activity day
    if (byDate.has(date)) {
      skipped += 1;
      continue;
    }

    if (parts.length === 0) {
      byDate.set(date, [{ date, category: "coding", model: ALL_LANGUAGES, seconds: Math.round(totalSec) }]);
      continue;
    }

    const rows: ExternalImportRow[] = [];
    if (partsSum > totalSec + 1) {
      const scale = totalSec / partsSum;
      for (const p of parts) {
        const s = Math.round(p.seconds * scale);
        if (s > 0) rows.push({ date, category: "coding", model: p.name, seconds: s });
      }
    } else {
      for (const p of parts) {
        const s = Math.round(p.seconds);
        if (s > 0) rows.push({ date, category: "coding", model: p.name, seconds: s });
      }
      const rest = Math.round(totalSec - partsSum);
      if (rest > 1) {
        rows.push({ date, category: "coding", model: OTHER_LANGUAGES, seconds: rest });
      }
    }
    if (rows.length > 0) byDate.set(date, rows);
  }

  if (skipped > 0) {
    warnings.push(`${skipped} ${skipped === 1 ? "entry was" : "entries were"} unreadable or duplicate and left out.`);
  }

  const dates = [...byDate.keys()].sort();
  if (dates.length === 0) {
    return importFailure("no_history", "WakaTime export lists no active coding days, so nothing was imported.");
  }

  const user = asRecord(root.user);
  const inferredRef = typeof user?.username === "string" && user.username.trim()
    ? user.username.trim().slice(0, 64)
    : ref ?? null;

  return {
    ok: true,
    history: {
      source: "wakatime",
      ref: inferredRef,
      metricKind: "seconds",
      rows: dates.flatMap((date) => byDate.get(date)!),
      firstDay: dates[0],
      lastDay: dates[dates.length - 1],
      warnings,
    },
  };
}
