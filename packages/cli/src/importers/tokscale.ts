// Pure parser for `tokscale` JSON exports (`tokscale graph --output`, `tokscale daily --json`,
// `tokscale --json`). Supports the documented `contributions[]` graph export and `daily[]` /
// `entries[]` daily cost lists. Zero network, zero fabrication.

import { NO_MODEL_DETAIL, OTHER_MODELS } from "../../../core/src/import/records.ts";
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isoDayFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const candidate = trimmed.length >= 10 ? trimmed.slice(0, 10) : trimmed;
  return isIsoDay(candidate) ? candidate : null;
}

function readCost(obj: Record<string, unknown> | null): number | null {
  if (!obj) return null;
  for (const key of ["cost", "totalCost", "total_cost", "usd", "totalUsd", "total_usd", "total"]) {
    if (isAmount(obj[key])) return obj[key];
  }
  return null;
}

interface ParsedModelPart {
  model: string;
  usd: number;
}

function readSourceModels(raw: unknown): ParsedModelPart[] {
  const out: ParsedModelPart[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw.slice(0, MAX_MODELS_PER_DAY)) {
      const obj = asRecord(item);
      if (!obj) continue;
      const usd = readCost(obj);
      if (usd === null || usd <= 0) continue;
      const rawName = obj.modelId ?? obj.model ?? obj.modelName ?? obj.name;
      const prefix = typeof obj.source === "string" ? cleanModelName(obj.source) : "";
      const base = cleanModelName(rawName);
      const model = base ? (prefix && !base.toLowerCase().startsWith(prefix.toLowerCase()) ? `[${prefix}] ${base}` : base) : prefix;
      if (model) out.push({ model: model.slice(0, 96), usd });
    }
    return out;
  }
  const map = asRecord(raw);
  if (map) {
    for (const [name, value] of Object.entries(map).slice(0, MAX_MODELS_PER_DAY)) {
      const model = cleanModelName(name);
      if (!model) continue;
      if (isAmount(value) && value > 0) {
        out.push({ model, usd: value });
      } else {
        const nested = asRecord(value);
        const usd = readCost(nested);
        if (usd !== null && usd > 0) out.push({ model, usd });
      }
    }
  }
  return out;
}

function normalizeDayRows(date: string, dayUsd: number, models: ParsedModelPart[]): ExternalImportRow[] {
  if (dayUsd <= 0) return [];
  // Merge duplicate model labels within the same day.
  const merged = new Map<string, number>();
  for (const part of models) {
    if (part.usd <= 0) continue;
    merged.set(part.model, (merged.get(part.model) ?? 0) + part.usd);
  }
  const listed = [...merged.entries()]
    .map(([model, usd]) => ({ model, usd }))
    .sort((a, b) => b.usd - a.usd || a.model.localeCompare(b.model));

  if (listed.length === 0) {
    return [{ date, category: "coding", model: NO_MODEL_DETAIL, usd: dayUsd }];
  }
  const listedSum = listed.reduce((sum, part) => sum + part.usd, 0);
  if (listedSum > dayUsd + 0.005) {
    const scale = dayUsd / listedSum;
    return listed.map((part) => ({
      date,
      category: "coding",
      model: part.model,
      usd: part.usd * scale,
    }));
  }
  const rest = dayUsd - listedSum;
  const rows: ExternalImportRow[] = listed.map((part) => ({
    date,
    category: "coding",
    model: part.model,
    usd: part.usd,
  }));
  if (rest > 0.005) {
    rows.push({ date, category: "coding", model: OTHER_MODELS, usd: rest });
  }
  return rows;
}

export function parseTokscaleExport(input: string, ref?: string | null): ExternalParseResult {
  const text = input ?? "";
  if (!text.trim()) {
    return importFailure("empty_input", "Tokscale export file is empty.");
  }
  if (text.length > MAX_INPUT_CHARS) {
    return importFailure("not_this_source", "That file is too large to be a Tokscale JSON export.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return importFailure("not_this_source", `Not valid JSON for Tokscale import: ${msg}`);
  }

  const root = asRecord(parsed);
  if (!root) {
    return importFailure("not_this_source", "Expected a Tokscale JSON object with `contributions`, `daily`, or `entries`.");
  }

  const rawList = Array.isArray(root.contributions)
    ? root.contributions
    : Array.isArray(root.daily)
      ? root.daily
      : Array.isArray(root.entries)
        ? root.entries
        : null;

  if (!rawList) {
    return importFailure(
      "not_this_source",
      "This JSON does not look like a Tokscale export (missing `contributions`, `daily`, or `entries` array).",
    );
  }

  const warnings: string[] = [];
  if (rawList.length > MAX_IMPORT_DAYS) {
    warnings.push(`Only the first ${MAX_IMPORT_DAYS} days were read.`);
  }

  const byDate = new Map<string, ExternalImportRow[]>();
  let skipped = 0;

  for (const item of rawList.slice(0, MAX_IMPORT_DAYS)) {
    const row = asRecord(item);
    const date = row ? isoDayFrom(row.date ?? row.day ?? row.period) : null;
    if (!row || !date) {
      skipped += 1;
      continue;
    }

    const totals = asRecord(row.totals);
    const models = [
      ...readSourceModels(row.sources),
      ...readSourceModels(row.models),
      ...readSourceModels(row.byModel),
      ...readSourceModels(row.modelBreakdowns),
    ];
    const directUsd = readCost(totals) ?? readCost(row);
    const modelsUsd = models.reduce((sum, part) => sum + part.usd, 0);
    const dayUsd = directUsd !== null ? directUsd : (modelsUsd > 0 ? modelsUsd : null);

    if (dayUsd === null) {
      skipped += 1;
      continue;
    }
    if (dayUsd === 0) continue; // inactive day in contribution graph — normal, not an error
    if (byDate.has(date)) {
      skipped += 1;
      continue;
    }
    byDate.set(date, normalizeDayRows(date, dayUsd, models));
  }

  if (skipped > 0) {
    warnings.push(`${skipped} ${skipped === 1 ? "entry was" : "entries were"} unreadable or duplicate and left out.`);
  }

  const dates = [...byDate.keys()].sort();
  if (dates.length === 0) {
    return importFailure("no_history", "Tokscale export lists no days with positive USD spend, so nothing was imported.");
  }

  const rows = dates.flatMap((date) => byDate.get(date)!);
  const summary = asRecord(root.summary) ?? asRecord(root.totals);
  const statedTotal = readCost(summary);
  const listedTotal = rows.reduce((sum, r) => sum + (r.usd ?? 0), 0);
  if (statedTotal !== null && Math.abs(statedTotal - listedTotal) > Math.max(1, statedTotal * 0.01)) {
    warnings.push("Tokscale summary total and daily list differ. The daily list is what is imported.");
  }

  const meta = asRecord(root.meta);
  const inferredRef = typeof meta?.username === "string" && meta.username.trim()
    ? meta.username.trim().slice(0, 64)
    : ref ?? null;

  return {
    ok: true,
    history: {
      source: "tokscale",
      ref: inferredRef,
      metricKind: "usd",
      rows,
      firstDay: dates[0],
      lastDay: dates[dates.length - 1],
      warnings,
    },
  };
}
