// ccusage daily export -> ImportedHistory.
//
// `npx ccusage daily --json` (and the tools built on its format) write:
//
//   { "daily": [ { "period": "2026-09-22", "totalCost": 270.63, "totalTokens": 156256961,
//                  "modelBreakdowns": [ { "modelName": "gpt-5.6-sol", "cost": 120.5,
//                                         "inputTokens": 1, "outputTokens": 2,
//                                         "cacheCreationTokens": 3, "cacheReadTokens": 4 } ],
//                  "agents": [ ... the same, per coding agent ... ] } ],
//     "totals": { "totalCost": ..., "totalTokens": ... } }
//
// Older versions name the day `date` instead of `period`. Costs are API-equivalent USD.
// The parser reads the day's own totals and its per-model split; it does not add up agents
// itself, because the day's top-level figures already cover every agent.

import {
  MAX_IMPORT_DAYS,
  MAX_INPUT_CHARS,
  MAX_MODELS_PER_DAY,
  cleanModelName,
  importFailure,
  isAmount,
  isIsoDay,
  type ImportResult,
  type ImportedDay,
  type ImportedModelCost,
} from "./types.ts";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

const TOKEN_FIELDS = ["inputTokens", "outputTokens", "cacheCreationTokens", "cacheReadTokens"] as const;

/** A row's tokens: its stated total, else the sum of its token classes, else null. */
function tokensOf(row: Record<string, unknown>): number | null {
  if (isAmount(row.totalTokens)) return Math.round(row.totalTokens);
  const parts = TOKEN_FIELDS.map((field) => row[field]).filter(isAmount);
  return parts.length ? Math.round(parts.reduce((sum, part) => sum + part, 0)) : null;
}

/** A model name without the "[agent] " prefix ccusage adds when it merges agents. */
function modelName(raw: unknown): string {
  return cleanModelName(typeof raw === "string" ? raw.replace(/^\[[^\]]{1,40}\]\s*/, "") : raw);
}

function readDay(row: Record<string, unknown>): ImportedDay | null {
  const date = typeof row.period === "string" ? row.period : row.date;
  if (!isIsoDay(date)) return null;
  const split = Array.isArray(row.modelBreakdowns) ? row.modelBreakdowns : [];
  const byModel = new Map<string, ImportedModelCost>();
  for (const item of split.slice(0, MAX_MODELS_PER_DAY)) {
    const part = record(item);
    if (!part) continue;
    const model = modelName(part.modelName);
    const usd = isAmount(part.cost) ? part.cost : 0;
    const tokens = tokensOf(part) ?? 0;
    if (!model || (usd <= 0 && tokens <= 0)) continue;
    // The same model under two agents is one model for the day.
    const current = byModel.get(model) ?? { model, usd: 0, tokens: 0 };
    current.usd += usd;
    current.tokens = (current.tokens ?? 0) + tokens;
    byModel.set(model, current);
  }
  const models = [...byModel.values()].sort((a, b) => b.usd - a.usd || a.model.localeCompare(b.model));
  const statedUsd = isAmount(row.totalCost) ? row.totalCost : null;
  const usd = statedUsd ?? models.reduce((sum, part) => sum + part.usd, 0);
  const tokens = tokensOf(row) ?? (models.length ? models.reduce((sum, part) => sum + (part.tokens ?? 0), 0) : null);
  if (usd <= 0 && !(tokens && tokens > 0)) return null;
  return { date, usd, tokens, models };
}

export function parseCcusageExport(input: string): ImportResult {
  const text = (input ?? "").trim();
  if (!text) return importFailure("empty_input", "The file is empty. Export it with: npx ccusage daily --json > cc.json");
  if (text.length > MAX_INPUT_CHARS) return importFailure("not_this_source", "That file is too large to be a ccusage daily export.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return importFailure("not_this_source", `That is not a JSON file (${error instanceof Error ? error.message.slice(0, 80) : "unreadable"}). Export it with: npx ccusage daily --json > cc.json`);
  }
  const root = record(parsed);
  if (!root || !Array.isArray(root.daily)) {
    // The monthly and session reports have their own top-level lists; say which one is needed.
    const other = root && (Array.isArray(root.monthly) || Array.isArray(root.sessions) || Array.isArray(root.weekly));
    return importFailure("not_this_source", other
      ? "This is a ccusage report, but not the daily one. Export it with: npx ccusage daily --json > cc.json"
      : "This is not a ccusage daily export. Export it with: npx ccusage daily --json > cc.json");
  }

  const warnings: string[] = [];
  const byDate = new Map<string, ImportedDay>();
  let skipped = 0;
  for (const item of root.daily.slice(0, MAX_IMPORT_DAYS)) {
    const row = record(item);
    const day = row ? readDay(row) : null;
    if (!day) { skipped += 1; continue; }
    if (byDate.has(day.date)) { skipped += 1; continue; }
    byDate.set(day.date, day);
  }
  if (root.daily.length > MAX_IMPORT_DAYS) warnings.push(`Only the first ${MAX_IMPORT_DAYS} days were read.`);
  if (skipped > 0) warnings.push(`${skipped} ${skipped === 1 ? "day was" : "days were"} empty or unreadable and left out.`);
  const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (days.length === 0) return importFailure("no_history", "That export lists no usage days, so there is nothing to import.");

  const totals = record(root.totals);
  const statedUsd = totals && isAmount(totals.totalCost) ? totals.totalCost : null;
  const listedUsd = days.reduce((sum, day) => sum + day.usd, 0);
  if (statedUsd !== null && Math.abs(statedUsd - listedUsd) > Math.max(1, statedUsd * 0.01)) {
    warnings.push("The file's total and its daily list differ. The daily list is what is imported.");
  }
  return {
    ok: true,
    warnings,
    history: {
      source: "ccusage",
      ref: null,
      days,
      firstDay: days[0].date,
      lastDay: days[days.length - 1].date,
      totals: { usd: statedUsd, tokens: totals ? tokensOf(totals) : null, rank: null },
    },
  };
}
