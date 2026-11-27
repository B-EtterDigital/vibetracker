// Pure parsers for generic CSV and generic JSON daily usage exports.
//
// Every imported record is tagged with explicit provenance (`provider: "csv-import"` or
// `"json-import"`, `operation: "import-external"`, `quantity: 0`, `verified: false`) so
// imported rows can never spoof native providers or operation counts, and coding USD rows
// participate in zero-double-count overlap deduction against local logs.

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
import type { Category } from "../../../core/src/schema/record.ts";
import type { ExternalImportRow, ExternalParseResult } from "./types.ts";

const VALID_CATEGORIES = new Set<Category>(["llm", "coding", "image", "video", "music", "audio", "3d", "other"]);

function normalizeCategory(value: unknown): Category {
  if (typeof value !== "string") return "coding";
  const c = value.trim().toLowerCase() as Category;
  return VALID_CATEGORIES.has(c) ? c : "coding";
}

function isoDayFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const candidate = trimmed.length >= 10 ? trimmed.slice(0, 10) : trimmed;
  return isIsoDay(candidate) ? candidate : null;
}

function parseUsdValue(value: unknown): number | null {
  if (isAmount(value)) return value;
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return isAmount(n) ? n : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function combineModelLabel(providerRaw: unknown, modelRaw: unknown): string {
  const provider = cleanModelName(providerRaw);
  const model = cleanModelName(modelRaw);
  if (provider && model) {
    if (model.toLowerCase().startsWith(`[${provider.toLowerCase()}]`)) return model;
    return `[${provider}] ${model}`.slice(0, 96);
  }
  return model || provider || NO_MODEL_DETAIL;
}

/** RFC-4180 CSV parser supporting quoted fields, escaped quotes (`""`), CRLF/LF, and UTF-8 BOM. */
function parseCsvRows(input: string): string[][] {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

const DATE_HEADERS = new Set(["date", "day", "ts", "timestamp", "period"]);
const USD_HEADERS = new Set(["usd", "cost", "cost_usd", "spend", "spend_usd", "total_cost", "total", "amount_usd", "usdest", "usd_est"]);
const MODEL_HEADERS = new Set(["model", "model_name", "modelname", "model_id", "modelid"]);
const PROVIDER_HEADERS = new Set(["provider", "source_provider", "tool", "agent"]);
const CATEGORY_HEADERS = new Set(["category", "domain"]);

function findHeaderIndex(headers: readonly string[], candidates: ReadonlySet<string>): number {
  return headers.findIndex((h) => candidates.has(h));
}

export function parseGenericCsv(input: string, ref?: string | null): ExternalParseResult {
  const text = input ?? "";
  if (!text.trim()) {
    return importFailure("empty_input", "CSV file is empty.");
  }
  if (text.length > MAX_INPUT_CHARS) {
    return importFailure("not_this_source", "That CSV file is too large to import.");
  }

  const parsedRows = parseCsvRows(text);
  if (parsedRows.length < 2) {
    return importFailure("not_this_source", "CSV must include a header row and at least one data row.");
  }

  const headers = parsedRows[0].map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  const dateIdx = findHeaderIndex(headers, DATE_HEADERS);
  const usdIdx = findHeaderIndex(headers, USD_HEADERS);
  const modelIdx = findHeaderIndex(headers, MODEL_HEADERS);
  const providerIdx = findHeaderIndex(headers, PROVIDER_HEADERS);
  const categoryIdx = findHeaderIndex(headers, CATEGORY_HEADERS);

  if (dateIdx < 0 || usdIdx < 0) {
    return importFailure(
      "not_this_source",
      "CSV header must include a date column (`date`/`day`/`ts`) and a USD spend column (`usd`/`cost`/`spend`/`total`).",
    );
  }

  const warnings: string[] = [];
  const grouped = new Map<string, ExternalImportRow>();
  const distinctDates = new Set<string>();
  let skipped = 0;

  for (const cells of parsedRows.slice(1)) {
    const date = isoDayFrom(cells[dateIdx]);
    const usd = parseUsdValue(cells[usdIdx]);
    if (!date || usd === null) {
      skipped += 1;
      continue;
    }
    if (usd === 0) continue;
    if (!distinctDates.has(date) && distinctDates.size >= MAX_IMPORT_DAYS) {
      warnings.push(`Only the first ${MAX_IMPORT_DAYS} distinct days were read.`);
      break;
    }
    distinctDates.add(date);
    const category = categoryIdx >= 0 ? normalizeCategory(cells[categoryIdx]) : "coding";
    const model = combineModelLabel(
      providerIdx >= 0 ? cells[providerIdx] : undefined,
      modelIdx >= 0 ? cells[modelIdx] : undefined,
    );
    const key = `${date}\u0000${category}\u0000${model}`;
    const existing = grouped.get(key);
    if (existing) {
      grouped.set(key, { ...existing, usd: (existing.usd ?? 0) + usd });
    } else {
      grouped.set(key, { date, category, model, usd });
    }
  }

  if (skipped > 0) {
    warnings.push(`${skipped} ${skipped === 1 ? "row was" : "rows were"} unreadable and left out.`);
  }
  const rows = [...grouped.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.category.localeCompare(b.category) || a.model.localeCompare(b.model),
  );
  if (rows.length === 0) {
    return importFailure("no_history", "CSV contained no rows with valid date and positive USD spend.");
  }

  const dates = [...distinctDates].sort();
  return {
    ok: true,
    history: {
      source: "csv",
      ref: ref ?? null,
      metricKind: "usd",
      rows,
      firstDay: dates[0],
      lastDay: dates[dates.length - 1],
      warnings,
    },
  };
}

function readRowUsd(obj: Record<string, unknown>): number | null {
  for (const key of ["usd", "usdEst", "cost", "costUsd", "cost_usd", "spend", "spendUsd", "totalCost", "total_cost", "total", "amountUsd"]) {
    const value = parseUsdValue(obj[key]);
    if (value !== null) return value;
  }
  return null;
}

export function parseGenericJson(input: string, ref?: string | null): ExternalParseResult {
  const text = input ?? "";
  if (!text.trim()) {
    return importFailure("empty_input", "JSON file is empty.");
  }
  if (text.length > MAX_INPUT_CHARS) {
    return importFailure("not_this_source", "That JSON file is too large to import.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return importFailure("not_this_source", `Not valid JSON: ${msg}`);
  }

  let rawList: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else {
    const root = asRecord(parsed);
    if (root) {
      for (const key of ["daily", "records", "entries", "items", "data", "days"]) {
        if (Array.isArray(root[key])) {
          rawList = root[key] as unknown[];
          break;
        }
      }
    }
  }

  if (!rawList) {
    return importFailure(
      "not_this_source",
      "Expected a JSON array of usage entries or an object with a `daily`, `records`, `entries`, or `data` array.",
    );
  }

  const warnings: string[] = [];
  const grouped = new Map<string, ExternalImportRow>();
  const distinctDates = new Set<string>();
  let skipped = 0;

  const addRow = (date: string, category: Category, model: string, usd: number) => {
    const key = `${date}\u0000${category}\u0000${model}`;
    const existing = grouped.get(key);
    if (existing) {
      grouped.set(key, { ...existing, usd: (existing.usd ?? 0) + usd });
    } else {
      grouped.set(key, { date, category, model, usd });
    }
  };

  for (const item of rawList) {
    const obj = asRecord(item);
    const date = obj ? isoDayFrom(obj.date ?? obj.day ?? obj.ts ?? obj.timestamp ?? obj.period) : null;
    if (!obj || !date) {
      skipped += 1;
      continue;
    }

    const category = normalizeCategory(obj.category);
    const byModel = asRecord(obj.byModel);
    const dayUsd = readRowUsd(obj);

    if (!distinctDates.has(date) && distinctDates.size >= MAX_IMPORT_DAYS) {
      warnings.push(`Only the first ${MAX_IMPORT_DAYS} distinct days were read.`);
      break;
    }

    if (byModel) {
      const parts: Array<{ model: string; usd: number }> = [];
      for (const [name, value] of Object.entries(byModel).slice(0, MAX_MODELS_PER_DAY)) {
        const model = cleanModelName(name);
        const amount = parseUsdValue(value);
        if (model && amount !== null && amount > 0) parts.push({ model, usd: amount });
      }
      const listedSum = parts.reduce((sum, p) => sum + p.usd, 0);
      const effectiveTotal = dayUsd !== null ? dayUsd : listedSum;
      if (effectiveTotal <= 0) {
        if (dayUsd === null) skipped += 1;
        continue;
      }
      distinctDates.add(date);
      if (parts.length === 0) {
        addRow(date, category, combineModelLabel(obj.provider, obj.model), effectiveTotal);
      } else if (listedSum > effectiveTotal + 0.005) {
        const scale = effectiveTotal / listedSum;
        for (const p of parts) addRow(date, category, p.model, p.usd * scale);
      } else {
        for (const p of parts) addRow(date, category, p.model, p.usd);
        const rest = effectiveTotal - listedSum;
        if (rest > 0.005) addRow(date, category, OTHER_MODELS, rest);
      }
      continue;
    }

    if (dayUsd === null) {
      skipped += 1;
      continue;
    }
    if (dayUsd === 0) continue;
    distinctDates.add(date);
    addRow(date, category, combineModelLabel(obj.provider, obj.model ?? obj.modelName), dayUsd);
  }

  if (skipped > 0) {
    warnings.push(`${skipped} ${skipped === 1 ? "entry was" : "entries were"} unreadable and left out.`);
  }
  const rows = [...grouped.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.category.localeCompare(b.category) || a.model.localeCompare(b.model),
  );
  if (rows.length === 0) {
    return importFailure("no_history", "JSON contained no entries with valid date and positive USD spend.");
  }

  const dates = [...distinctDates].sort();
  return {
    ok: true,
    history: {
      source: "json",
      ref: ref ?? null,
      metricKind: "usd",
      rows,
      firstDay: dates[0],
      lastDay: dates[dates.length - 1],
      warnings,
    },
  };
}
