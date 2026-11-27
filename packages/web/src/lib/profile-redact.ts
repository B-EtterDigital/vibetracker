// Server-side redaction for a profile whose owner has not shared cost.
//
// Cost is every dollar amount and every provider credit count (credits are what a provider
// bills in, so they say what was spent; ruled 2026-11-27). Both are set to zero before the data
// is handed to anything that renders, so neither can travel to a browser inside a chart series,
// a tooltip or a component prop. Counts of work (operations, tokens, days) are untouched.
//
// Identity reads that need spend to stay stable (signal tier, archetype, hexagon scores) are
// computed from the full profile first; they output words and 0-100 scores, never amounts.

import type { ProfileView } from "./data.ts";

export function stripCost(profile: ProfileView): ProfileView {
  return {
    ...profile,
    latest: profile.latest ? { ...profile.latest, total_usd: 0, total_credits: 0 } : null,
    providers: profile.providers.map((row) => ({ ...row, usd: 0, credits: 0 })),
    usageDays: profile.usageDays.map((row) => ({ ...row, usd: 0, credits: 0 })),
    categories: profile.categories.map((row) => ({ ...row, usd: 0, credits: 0 })),
    providerDays: profile.providerDays.map((row) => ({ ...row, usd: 0, credits: 0 })),
    providerModels: profile.providerModels.map((row) => ({ ...row, usd: 0, credits: 0 })),
    agents: profile.agents?.map((row) => ({ ...row, cost: 0 })),
    // Declared subscriptions are a statement about spending.
    selfReportedSubs: undefined,
  };
}

const MEDIA_CATEGORIES = new Set(["image", "video", "music", "voice", "audio", "threed", "3d"]);

// What another route (compare, insights, proof, the share image) may read for this viewer. The
// profile page does its own finer gating block by block; this is the coarse data-level cut that
// keeps a hidden section from being read somewhere else.
export function redactForViewer(
  profile: ProfileView,
  sections: Readonly<Record<"cost_value" | "models_coding" | "models_media" | "activity_timeline" | "leaderboard_rank", boolean>>,
): ProfileView {
  let out = sections.cost_value ? profile : stripCost(profile);
  if (!sections.models_coding) {
    out = {
      ...out,
      providerModels: out.providerModels.filter((row) => MEDIA_CATEGORIES.has(String(row.category ?? ""))),
      agents: [],
      tokenBreakdown: [],
      tools: [],
      toolStatements: [],
    };
  }
  if (!sections.models_media) {
    out = {
      ...out,
      providerModels: out.providerModels.filter((row) => !MEDIA_CATEGORIES.has(String(row.category ?? ""))),
      nativeMetrics: [],
    };
  }
  if (!sections.activity_timeline) out = { ...out, usageDays: [], providerDays: [] };
  if (!sections.leaderboard_rank) out = { ...out, rank: null };
  return out;
}

// The daily calendar is coloured by where each day's spend falls among the active days. With cost
// hidden it still needs that ordering, so each active day is given its percentile (1-100) in
// place of the amount. The shape of the year survives; the money does not.
export function spendPercentiles(
  days: ReadonlyArray<{ date: string; ops: number; usd: number }>,
): Array<{ date: string; ops: number; usd: number }> {
  const active = days.filter((day) => day.usd > 0).map((day) => day.usd).sort((a, b) => a - b);
  if (active.length === 0) return days.map((day) => ({ date: day.date, ops: day.ops, usd: 0 }));
  const rank = (value: number) => {
    let lo = 0;
    let hi = active.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (active[mid] <= value) lo = mid + 1; else hi = mid;
    }
    return Math.max(1, Math.round((lo / active.length) * 100));
  };
  return days.map((day) => ({ date: day.date, ops: day.ops, usd: day.usd > 0 ? rank(day.usd) : 0 }));
}
