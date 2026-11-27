// The Vibe Hexagon: six measured reads of how someone works with AI, drawn as one shape.
//
// Every axis is derived from aggregates the profile already carries. Nothing is invented: an axis
// whose inputs are missing is "not measured" (score null) and is drawn as a hollow vertex, never
// as a zero. Scores are 0-100 against the documented ceilings below. No axis reads a dollar
// amount for its score, and no dollar amount appears in any text this file produces.
//
//   volume         how much runs through          tokens (or operations when no tokens were measured)
//   range          how wide the work goes         disciplines and tracked sources
//   rhythm         how steady the practice is     active days in the last 90 tracked days
//   orchestration  how many agents work together  agent CLIs and days with two or more running
//   efficiency     how well context is reused     cache-read share of input context
//   output         what ships                     git commits and media generations

import type { ProfileView } from "./data.ts";
import { computeProfileSignals } from "./profile-signals.ts";
import { t } from "./i18n.ts";

export type HexAxisId = "volume" | "range" | "rhythm" | "orchestration" | "efficiency" | "output";

export interface HexDelta { direction: "up" | "down" | "flat"; text: string }
export interface HexRow { label: string; value: string }

export interface HexAxis {
  id: HexAxisId;
  label: string;
  question: string;
  score: number | null;
  grade: string;
  headline: string;
  facts: HexRow[];
  topTitle: string | null;
  top: HexRow[];
  // null = this axis has no daily series, so a 30-day change cannot be read.
  delta: HexDelta | null;
  color: string;
}

export interface VibeHexagon {
  axes: HexAxis[];
  measured: number;
  strongest: HexAxisId | null;
  shape: string;
  through: string | null;
}

export interface HexagonInput {
  // What this viewer may see. Model and tool names appear only where their section is visible.
  showCodingModels: boolean;
  showMediaModels: boolean;
  categoryLabel: (id: string) => string;
  agentLabel: (id: string) => string;
}

// Ceilings: the value at which an axis reads 100. Floors: the value at which it starts to read.
// Volume and output are logarithmic, because usage spans many orders of magnitude. The ceilings
// sit above the heaviest profiles on the board today, so a 100 stays rare and the shape keeps
// telling people apart at the top.
export const HEX_SCALE = {
  tokensFloor: 1e6, tokensCeiling: 250e9,
  opsFloor: 100, opsCeiling: 2.5e6,
  categoriesCeiling: 8, providersCeiling: 16,
  rhythmWindowDays: 90,
  agentsCeiling: 6, crossProviderDaysCeiling: 90,
  shipFloor: 10, shipCeiling: 20000,
} as const;

export const HEX_COLORS: Record<HexAxisId, string> = {
  volume: "#2ee8d6",
  range: "#9f7cff",
  rhythm: "#4f9bff",
  orchestration: "#ff4fd8",
  efficiency: "#ffc64d",
  output: "#ff9e64",
};

const DAY_MS = 86_400_000;
const MEDIA_CATEGORIES = new Set(["image", "video", "music", "voice", "audio", "threed", "3d"]);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const clamp = (n: number) => Math.max(0, Math.min(100, n));

export function logScore(value: number, floor: number, ceiling: number): number {
  if (!(value > floor)) return 0;
  return clamp((100 * (Math.log10(value) - Math.log10(floor))) / (Math.log10(ceiling) - Math.log10(floor)));
}

function compact(value: number): string {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: value >= 100e9 ? 0 : 1 }).format(value);
}

function int(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function shortDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : iso;
}

function gradeFor(score: number | null): string {
  if (score == null) return t("hexagon.grade.none", "not measured");
  if (score >= 85) return t("hexagon.grade.peak", "peak");
  if (score >= 65) return t("hexagon.grade.strong", "strong");
  if (score >= 40) return t("hexagon.grade.steady", "steady");
  return t("hexagon.grade.building", "building");
}

function dayOffset(anchor: string, iso: string): number {
  return Math.round((Date.parse(`${anchor}T00:00:00Z`) - Date.parse(`${iso}T00:00:00Z`)) / DAY_MS);
}

function isActive(day: { ops: number; usd: number; credits: number }): boolean {
  return day.ops > 0 || day.usd > 0 || day.credits > 0;
}

function deltaOf(current: number, previous: number, text: (diff: number) => string): HexDelta {
  const diff = current - previous;
  return { direction: diff > 0 ? "up" : diff < 0 ? "down" : "flat", text: text(diff) };
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

export function buildVibeHexagon(profile: ProfileView, input: HexagonInput): VibeHexagon {
  const signals = computeProfileSignals(profile);
  const days = profile.usageDays.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date));
  const anchor = days.reduce<string | null>((max, d) => (max == null || d.date > max ? d.date : max), null);

  // ---- volume ----
  const tokens = profile.totalTokens ?? 0;
  const ops = profile.providers.reduce((sum, p) => sum + p.ops, 0);
  const volumeScore = tokens > 0
    ? logScore(tokens, HEX_SCALE.tokensFloor, HEX_SCALE.tokensCeiling)
    : ops > 0 ? logScore(ops, HEX_SCALE.opsFloor, HEX_SCALE.opsCeiling) : null;

  const modelOps = new Map<string, { ops: number; media: boolean }>();
  for (const row of profile.providerModels) {
    const media = MEDIA_CATEGORIES.has(String(row.category ?? ""));
    if (media ? !input.showMediaModels : !input.showCodingModels) continue;
    // Dated snapshots of one model ("…-20251001") count as that model.
    const name = row.model.replace(/-\d{8}$/, "");
    const cur = modelOps.get(name) ?? { ops: 0, media };
    cur.ops += row.ops;
    modelOps.set(name, cur);
  }
  const modelTotal = [...modelOps.values()].reduce((sum, m) => sum + m.ops, 0);
  const topModels: HexRow[] = [...modelOps.entries()]
    .filter(([, m]) => m.ops > 0)
    .sort((a, b) => b[1].ops - a[1].ops || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([model, m]) => ({ label: model, value: `${Math.max(1, Math.round((m.ops / modelTotal) * 100))}%` }));

  // Daily spend is the one series held for every tracked day, so the 30-day change is read from
  // it as a percentage only. Operations stand in when a profile carries no spend at all.
  let volumeDelta: HexDelta | null = null;
  if (anchor) {
    const useSpend = days.some((d) => d.usd > 0);
    let cur = 0;
    let prev = 0;
    for (const d of days) {
      const offset = dayOffset(anchor, d.date);
      const value = useSpend ? d.usd : d.ops;
      if (offset >= 0 && offset < 30) cur += value;
      else if (offset >= 30 && offset < 60) prev += value;
    }
    if (prev > 0) {
      const pct = Math.round(((cur - prev) / prev) * 100);
      volumeDelta = deltaOf(pct, 0, () =>
        t("hexagon.delta.activity", "{pct}% activity vs the 30 days before", { pct: signed(pct) }));
    }
  }

  // ---- range ----
  const categoryRows = profile.categories.filter((c) => c.ops > 0 || c.credits > 0);
  const categoryCount = categoryRows.length;
  const providerCount = profile.providers.filter((p) => p.ops > 0 || p.usd > 0 || p.credits > 0).length;
  const rangeScore = providerCount > 0
    ? clamp(100 * (0.6 * Math.min(categoryCount / HEX_SCALE.categoriesCeiling, 1)
        + 0.4 * Math.min(providerCount / HEX_SCALE.providersCeiling, 1)))
    : null;
  const categoryOps = categoryRows.reduce((sum, c) => sum + c.ops, 0);
  const topDisciplines: HexRow[] = categoryRows
    .slice()
    .sort((a, b) => b.ops - a.ops || a.category.localeCompare(b.category))
    .slice(0, 3)
    .map((c) => {
      const share = categoryOps > 0 ? (c.ops / categoryOps) * 100 : 0;
      return { label: input.categoryLabel(c.category), value: share >= 1 ? `${Math.round(share)}%` : "<1%" };
    });
  let rangeDelta: HexDelta | null = null;
  if (anchor && profile.providerDays.length > 0) {
    const cur = new Set<string>();
    const prev = new Set<string>();
    for (const d of profile.providerDays) {
      if (!isActive(d)) continue;
      const offset = dayOffset(anchor, d.date);
      if (offset >= 0 && offset < 30) cur.add(d.provider);
      else if (offset >= 30 && offset < 60) prev.add(d.provider);
    }
    if (cur.size > 0 || prev.size > 0) {
      rangeDelta = deltaOf(cur.size, prev.size, (diff) => diff === 0
        ? t("hexagon.delta.sources.flat", "{n} sources active, same as the 30 days before", { n: cur.size })
        : t("hexagon.delta.sources", "{n} sources active, {diff} vs the 30 days before", { n: cur.size, diff: signed(diff) }));
    }
  }

  // ---- rhythm ----
  const activeDays = days.filter(isActive);
  let active90 = 0;
  let cur30 = 0;
  let prev30 = 0;
  const activeSet = new Set<string>();
  if (anchor) {
    for (const d of activeDays) {
      activeSet.add(d.date);
      const offset = dayOffset(anchor, d.date);
      if (offset >= 0 && offset < HEX_SCALE.rhythmWindowDays) active90 += 1;
      if (offset >= 0 && offset < 30) cur30 += 1;
      else if (offset >= 30 && offset < 60) prev30 += 1;
    }
  }
  let streak = 0;
  if (anchor) {
    for (let t0 = Date.parse(`${anchor}T00:00:00Z`); activeSet.has(new Date(t0).toISOString().slice(0, 10)); t0 -= DAY_MS) {
      streak += 1;
    }
  }
  const rhythmScore = anchor && activeDays.length > 0
    ? clamp((100 * active90) / HEX_SCALE.rhythmWindowDays)
    : null;
  const rhythmDelta = anchor && activeDays.length > 0
    ? deltaOf(cur30, prev30, (diff) => diff === 0
        ? t("hexagon.delta.days.flat", "{n} active days, same as the 30 days before", { n: cur30 })
        : t("hexagon.delta.days", "{n} active days, {diff} vs the 30 days before", { n: cur30, diff: signed(diff) }))
    : null;

  // ---- orchestration ----
  const agents = (profile.agents ?? []).filter((a) => a.activeDays > 0 || a.tokens > 1e6);
  const crossDays = profile.crossProviderDays ?? 0;
  const orchestrationScore = agents.length > 0 || crossDays > 0
    ? clamp(100 * (0.5 * Math.min(agents.length / HEX_SCALE.agentsCeiling, 1)
        + 0.5 * Math.min(crossDays / HEX_SCALE.crossProviderDaysCeiling, 1)))
    : null;
  const topAgents: HexRow[] = input.showCodingModels
    ? agents
        .slice()
        .sort((a, b) => b.activeDays - a.activeDays || a.agent.localeCompare(b.agent))
        .slice(0, 3)
        .map((a) => ({ label: input.agentLabel(a.agent), value: t("hexagon.days", "{n} days", { n: int(a.activeDays) }) }))
    : [];

  // ---- efficiency ----
  const efficiencyScore = signals.hasTokens ? clamp(signals.cacheReuse * 100) : null;

  // ---- output ----
  const commitScore = logScore(signals.commits, HEX_SCALE.shipFloor, HEX_SCALE.shipCeiling);
  const mediaScore = logScore(signals.mediaGenerations, HEX_SCALE.shipFloor, HEX_SCALE.shipCeiling);
  const outputScore = signals.commits > 0 || signals.mediaGenerations > 0
    ? clamp(0.7 * Math.max(commitScore, mediaScore) + 0.3 * Math.min(commitScore, mediaScore))
    : null;
  const mediaTop: HexRow[] = profile.categories
    .filter((c) => MEDIA_CATEGORIES.has(c.category) && c.ops > 0)
    .sort((a, b) => b.ops - a.ops)
    .slice(0, 3)
    .map((c) => ({ label: input.categoryLabel(c.category), value: int(c.ops) }));

  const noSeries = null;
  const round = (score: number | null) => (score == null ? null : Math.round(score));

  const axes: HexAxis[] = [
    {
      id: "volume",
      label: t("hexagon.axis.volume", "Volume"),
      question: t("hexagon.axis.volume.q", "How much runs through"),
      score: round(volumeScore),
      grade: gradeFor(volumeScore),
      headline: tokens > 0
        ? t("hexagon.volume.tokens", "{n} tokens processed", { n: compact(tokens) })
        : ops > 0 ? t("hexagon.volume.ops", "{n} operations", { n: compact(ops) }) : t("hexagon.none", "No reading yet"),
      facts: [
        ...(tokens > 0 ? [{ label: t("hexagon.fact.tokens", "Tokens"), value: compact(tokens) }] : []),
        ...(ops > 0 ? [{ label: t("hexagon.fact.ops", "Operations"), value: compact(ops) }] : []),
      ],
      topTitle: topModels.length ? t("hexagon.top.models", "Most used models") : null,
      top: topModels,
      delta: volumeDelta,
      color: HEX_COLORS.volume,
    },
    {
      id: "range",
      label: t("hexagon.axis.range", "Range"),
      question: t("hexagon.axis.range.q", "How wide the work goes"),
      score: round(rangeScore),
      grade: gradeFor(rangeScore),
      headline: t("hexagon.range.headline", "{c} disciplines across {p} sources", { c: categoryCount, p: providerCount }),
      facts: [
        { label: t("hexagon.fact.disciplines", "Disciplines"), value: String(categoryCount) },
        { label: t("hexagon.fact.sources", "Tracked sources"), value: String(providerCount) },
      ],
      topTitle: topDisciplines.length ? t("hexagon.top.disciplines", "Where the work goes") : null,
      top: topDisciplines,
      delta: rangeDelta,
      color: HEX_COLORS.range,
    },
    {
      id: "rhythm",
      label: t("hexagon.axis.rhythm", "Rhythm"),
      question: t("hexagon.axis.rhythm.q", "How steady the practice is"),
      score: round(rhythmScore),
      grade: gradeFor(rhythmScore),
      headline: rhythmScore == null
        ? t("hexagon.none", "No reading yet")
        : t("hexagon.rhythm.headline", "Active on {n} of the last {w} tracked days", { n: active90, w: HEX_SCALE.rhythmWindowDays }),
      facts: [
        { label: t("hexagon.fact.activeDays", "Active days, all time"), value: int(activeDays.length) },
        { label: t("hexagon.fact.streak", "Current streak"), value: t("hexagon.days", "{n} days", { n: int(streak) }) },
      ],
      topTitle: null,
      top: [],
      delta: rhythmDelta,
      color: HEX_COLORS.rhythm,
    },
    {
      id: "orchestration",
      label: t("hexagon.axis.orchestration", "Orchestration"),
      question: t("hexagon.axis.orchestration.q", "How many agents work together"),
      score: round(orchestrationScore),
      grade: gradeFor(orchestrationScore),
      headline: orchestrationScore == null
        ? t("hexagon.orchestration.none", "No agent breakdown in this upload")
        : t("hexagon.orchestration.headline", "{a} agent CLIs, {d} days with two or more running", { a: agents.length, d: int(crossDays) }),
      facts: [
        { label: t("hexagon.fact.agents", "Agent CLIs"), value: String(agents.length) },
        { label: t("hexagon.fact.crossDays", "Multi-agent days"), value: int(crossDays) },
      ],
      topTitle: topAgents.length ? t("hexagon.top.agents", "Most active agents") : null,
      top: topAgents,
      delta: noSeries,
      color: HEX_COLORS.orchestration,
    },
    {
      id: "efficiency",
      label: t("hexagon.axis.efficiency", "Efficiency"),
      question: t("hexagon.axis.efficiency.q", "How well context is reused"),
      score: round(efficiencyScore),
      grade: gradeFor(efficiencyScore),
      headline: efficiencyScore == null
        ? t("hexagon.efficiency.none", "No token breakdown in this upload")
        : t("hexagon.efficiency.headline", "{pct}% of input context comes from cache", { pct: Math.round(signals.cacheReuse * 100) }),
      facts: efficiencyScore == null ? [] : [
        { label: t("hexagon.fact.cache", "Cache reuse"), value: `${Math.round(signals.cacheReuse * 100)}%` },
        { label: t("hexagon.fact.typed", "Typed and read by hand"), value: `${Math.max(signals.humanRatio > 0 ? 1 : 0, Math.round(signals.humanRatio * 100))}%` },
      ],
      topTitle: null,
      top: [],
      delta: noSeries,
      color: HEX_COLORS.efficiency,
    },
    {
      id: "output",
      label: t("hexagon.axis.output", "Output"),
      question: t("hexagon.axis.output.q", "What ships"),
      score: round(outputScore),
      grade: gradeFor(outputScore),
      headline: outputScore == null
        ? t("hexagon.output.none", "No commits or media output measured")
        : t("hexagon.output.headline", "{c} commits, {m} media generations", { c: int(signals.commits), m: int(signals.mediaGenerations) }),
      facts: [
        ...(signals.commits > 0 ? [{ label: t("hexagon.fact.commits", "Git commits, last year"), value: int(signals.commits) }] : []),
        ...(signals.shipRate != null ? [{ label: t("hexagon.fact.shipRate", "Commits per billion tokens"), value: signals.shipRate >= 10 ? int(signals.shipRate) : signals.shipRate.toFixed(1) }] : []),
        ...(signals.mediaGenerations > 0 ? [{ label: t("hexagon.fact.media", "Media generations"), value: int(signals.mediaGenerations) }] : []),
      ],
      topTitle: mediaTop.length ? t("hexagon.top.media", "Media made") : null,
      top: mediaTop,
      delta: noSeries,
      color: HEX_COLORS.output,
    },
  ];

  const measuredAxes = axes.filter((a) => a.score != null);
  const strongest = measuredAxes.slice().sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0] ?? null;
  const weakest = measuredAxes.slice().sort((a, b) => (a.score ?? 0) - (b.score ?? 0))[0] ?? null;
  const shape = !strongest
    ? t("hexagon.shape.empty", "Not enough data to draw a shape yet.")
    : measuredAxes.length === 1 || !weakest || weakest.id === strongest.id
      ? t("hexagon.shape.single", "{a} is the one axis measured so far.", { a: strongest.label })
      : t("hexagon.shape.read", "Leans on {a}. {b} has the most room to grow.", { a: strongest.label.toLowerCase(), b: weakest.label });

  return {
    axes,
    measured: measuredAxes.length,
    strongest: strongest?.id ?? null,
    shape,
    through: anchor ? shortDate(anchor) : null,
  };
}
