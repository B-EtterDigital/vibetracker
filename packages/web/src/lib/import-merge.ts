// The read-time merge of imported history into a profile. Pure: no database, no clock.
//
// For each imported day it counts only what the profile's own uploaded coding rows do not cover
// (the same rule as the CLI, from core), and adds the result under the import's own provider
// with zero operations and zero credits. Everything it adds is a dollar amount, so stripCost
// removes it for any viewer the owner does not share cost with.

import { IMPORT_SOURCES, importSourceOfProvider, splitCounted, uncoveredUsdByDay } from "../../../core/src/import/records.ts";
import type { ImportSourceId } from "../../../core/src/import/types.ts";
import type { ProfileView } from "./data.ts";

export interface IdentityImportRow {
  source: ImportSourceId;
  ref: string | null;
  day: string;
  model: string;
  statedUsd: number;
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** Coding spend per day that the profile's own upload already shows. */
function ownCodingUsdByDay(profile: ProfileView): Map<string, number> {
  const out = new Map<string, number>();
  // A row without a category (older uploads) counts as coding: when in doubt a row covers, which
  // can only count an import for less, never twice.
  const coding = profile.providerDays.filter((row) => (row.category == null || row.category === "coding") && !importSourceOfProvider(row.provider));
  if (coding.length) {
    for (const row of coding) out.set(row.date, (out.get(row.date) ?? 0) + Math.max(0, row.usd));
    return out;
  }
  // Uploads with no per-provider days at all: all of a day's spend counts as covering it.
  for (const day of profile.usageDays) out.set(day.date, (out.get(day.date) ?? 0) + Math.max(0, day.usd));
  return out;
}

export interface MergedImport {
  source: ImportSourceId;
  ref: string | null;
  days: number;
  firstDay: string;
  lastDay: string;
}

/** The profile with its imports added. A profile without an upload is returned unchanged. */
export function mergeImportsIntoProfile(profile: ProfileView, rows: readonly IdentityImportRow[]): ProfileView {
  if (!rows.length || !profile.latest) return profile;
  const own = ownCodingUsdByDay(profile);
  const providers = [...profile.providers];
  const providerDays = [...profile.providerDays];
  const providerModels = [...profile.providerModels];
  const usageByDay = new Map(profile.usageDays.map((day) => [day.date, { ...day }]));
  const categories = profile.categories.map((row) => ({ ...row }));
  let addedTotal = 0;
  const merged: MergedImport[] = [];

  const sources = [...new Set(rows.map((row) => row.source))];
  for (const source of sources) {
    const provider = IMPORT_SOURCES[source].provider;
    const mine = rows.filter((row) => row.source === source);
    const byDay = new Map<string, IdentityImportRow[]>();
    for (const row of mine) { const list = byDay.get(row.day); if (list) list.push(row); else byDay.set(row.day, [row]); }
    const stated = new Map([...byDay].map(([day, list]) => [day, list.reduce((sum, row) => sum + row.statedUsd, 0)]));
    const uncovered = uncoveredUsdByDay(stated, own);

    let sourceTotal = 0;
    const byModel = new Map<string, number>();
    for (const [day, list] of [...byDay].sort((a, b) => a[0].localeCompare(b[0]))) {
      const counted = Math.min(stated.get(day) ?? 0, uncovered.get(day) ?? 0);
      if (counted <= 0.00005) continue;
      const shares = splitCounted(list.map((row) => ({ model: row.model, usd: row.statedUsd })), counted);
      list.forEach((row, index) => byModel.set(row.model, (byModel.get(row.model) ?? 0) + shares[index]));
      providerDays.push({ provider, category: "coding", date: day, ops: 0, credits: 0, usd: round4(counted) });
      const usage = usageByDay.get(day) ?? { date: day, ops: 0, credits: 0, usd: 0 };
      usage.usd = round4(usage.usd + counted);
      usageByDay.set(day, usage);
      sourceTotal += counted;
    }
    if (sourceTotal <= 0) continue;
    providers.push({ provider, ops: 0, credits: 0, usd: round4(sourceTotal) });
    for (const [model, usd] of byModel) providerModels.push({ provider, model, category: "coding", ops: 0, credits: 0, usd: round4(usd) });
    addedTotal += sourceTotal;
    const days = [...byDay.keys()].sort();
    merged.push({ source, ref: mine[0].ref, days: days.length, firstDay: days[0], lastDay: days[days.length - 1] });
  }
  if (addedTotal <= 0) return profile;

  const coding = categories.find((row) => row.category === "coding");
  if (coding) coding.usd = round4(coding.usd + addedTotal);
  else categories.push({ category: "coding", ops: 0, credits: 0, usd: round4(addedTotal) });

  return {
    ...profile,
    latest: { ...profile.latest, total_usd: round4(profile.latest.total_usd + addedTotal) },
    providers,
    providerDays,
    providerModels,
    categories,
    usageDays: [...usageByDay.values()].sort((a, b) => a.date.localeCompare(b.date)),
    imports: merged,
  };
}
