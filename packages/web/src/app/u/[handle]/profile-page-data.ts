// Data prep for the profile page that is not tied to its layout: the provider mix and insight
// rows for the cost panels, and the trait levels for the identity plate. Pure functions over the
// profile's aggregates, kept here so page.tsx stays a readable list of what is shown and when.

import type { ProfileView } from "../../../lib/data";
import { formatInt, formatUsd } from "../../../lib/leaderboard";
import { providerBrand } from "../../../lib/provider-brand";
import { fmtMeasure, levelFor } from "../../../lib/viber-levels";
import { vibeCategoryFor, vibeLabel } from "../../../../../core/src/vibe-categories";
import type { KeyValueRow, MixBar } from "./panels";

type ProviderRow = ProfileView["providers"][number];

export function buildProviderMix(
  byUsd: readonly ProviderRow[],
  label: (id: string) => string,
  primaryCategory: (id: string) => string,
): { rows: MixBar[]; rest: MixBar[]; more: string | null } {
  const usdTotal = byUsd.reduce((sum, p) => sum + p.usd, 0);
  const toMixBar = (p: ProviderRow): MixBar => {
    const brand = providerBrand(p.provider);
    return {
      id: p.provider,
      label: label(p.provider),
      amount: `${formatUsd(p.usd)} · ${formatInt(p.credits)} cr · ${formatInt(p.ops)} ops`,
      share: usdTotal > 0 ? (p.usd / usdTotal) * 100 : 0,
      mark: brand.mark,
      from: brand.from,
      to: brand.to,
      ink: brand.ink,
      logo: brand.logo,
      tag: vibeCategoryFor(primaryCategory(p.provider)).short,
    };
  };
  const rest = byUsd.slice(8);
  const restUsd = rest.reduce((sum, p) => sum + p.usd, 0);
  return {
    rows: byUsd.slice(0, 8).map(toMixBar),
    rest: rest.map(toMixBar),
    more: rest.length ? `+${rest.length} more · ${formatUsd(restUsd)}` : null,
  };
}

export function buildInsights(
  profile: ProfileView,
  facts: { usd: number; days: number },
  fmtDate: (iso: string) => string,
): KeyValueRow[] {
  type Day = ProfileView["usageDays"][number];
  const maxUsdDay = profile.usageDays.reduce((best, day) => (best == null || day.usd > best.usd ? day : best), null as Day | null);
  const maxOpsDay = profile.usageDays.reduce((best, day) => (best == null || day.ops > best.ops ? day : best), null as Day | null);
  return [
    { label: "Most expensive day", value: maxUsdDay ? `${formatUsd(maxUsdDay.usd)} on ${fmtDate(maxUsdDay.date)}` : "—" },
    { label: "Average daily cost", value: formatUsd(facts.usd / Math.max(facts.days, 1)) },
    { label: "Busiest day", value: maxOpsDay ? `${formatInt(maxOpsDay.ops)} ops on ${fmtDate(maxOpsDay.date)}` : "—" },
    { label: "Active days", value: String(facts.days) },
    { label: "Last sync", value: profile.latest ? fmtDate(profile.latest.created_at) : "—" },
  ];
}

// Trait LEVELS — ten per discipline, L1 easy, L10 earned over years (lib/viber-levels.ts).
// Creative traits level on credits burned, coding on operations; the medal artwork shares the
// C0VIBE achievement design language (pure-energy pucks, no animation).
export function buildTraitLevels(categories: ProfileView["categories"]) {
  return categories
    .filter((c) => c.ops > 0 || c.credits > 0)
    .map((c) => {
      const read = levelFor(c.category, c.credits, c.ops);
      return {
        id: c.category,
        label: vibeLabel(c.category).replace(/^AI\s+/i, ""),
        level: read.level,
        progress: read.progress,
        detail: read.next === null
          ? `MAX — ${fmtMeasure(read.value, read.measure)} banked`
          : `${fmtMeasure(read.value, read.measure)} · next level at ${fmtMeasure(read.next, read.measure)}`,
      };
    })
    .sort((a, b) => b.level - a.level || b.progress - a.progress);
}
