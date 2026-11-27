// What the import page shows of a parsed history: small enough to send to a browser, and the
// same shape whether the history came from a fetched profile or a file read in the browser.
// Nothing here is stored anywhere; a preview is only for the person looking at it.

import type { ImportResult, ImportSourceId, ImportedHistory } from "../../../core/src/import/types.ts";

export interface ImportPreview {
  source: ImportSourceId;
  ref: string | null;
  days: Array<{ date: string; usd: number; tokens: number | null }>;
  firstDay: string;
  lastDay: string;
  listedUsd: number;
  listedTokens: number | null;
  daysWithModels: number;
  topModels: Array<{ model: string; usd: number }>;
  stated: ImportedHistory["totals"];
  warnings: string[];
}

export type ImportPreviewAnswer =
  | { ok: true; preview: ImportPreview }
  | { ok: false; code: string; message: string };

const round2 = (value: number) => Math.round(value * 100) / 100;

export function previewOf(result: ImportResult): ImportPreviewAnswer {
  if (!result.ok) return { ok: false, code: result.code, message: result.message };
  const { history } = result;
  const byModel = new Map<string, number>();
  for (const day of history.days) for (const part of day.models) byModel.set(part.model, (byModel.get(part.model) ?? 0) + part.usd);
  const tokenDays = history.days.filter((day) => day.tokens !== null);
  return {
    ok: true,
    preview: {
      source: history.source,
      ref: history.ref,
      days: history.days.map((day) => ({ date: day.date, usd: round2(day.usd), tokens: day.tokens })),
      firstDay: history.firstDay ?? history.days[0].date,
      lastDay: history.lastDay ?? history.days[history.days.length - 1].date,
      listedUsd: round2(history.days.reduce((sum, day) => sum + day.usd, 0)),
      listedTokens: tokenDays.length ? tokenDays.reduce((sum, day) => sum + (day.tokens ?? 0), 0) : null,
      daysWithModels: history.days.filter((day) => day.models.length > 0).length,
      topModels: [...byModel.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 8)
        .map(([model, usd]) => ({ model, usd: round2(usd) })),
      stated: history.totals,
      warnings: result.warnings,
    },
  };
}
