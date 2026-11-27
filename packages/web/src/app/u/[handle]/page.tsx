import { notFound } from "next/navigation";
import { cache, type ReactNode } from "react";
import { loadProfileRows, loadVisibility } from "../../../lib/profile-public";
import { usageReaderKind } from "../../../lib/supabase";
import { spendPercentiles, stripCost } from "../../../lib/profile-redact";
import { buildVibeHexagon } from "../../../lib/vibe-hexagon";
import { t } from "../../../lib/i18n";
import { buildDemoProfile, DEMO_HANDLE } from "../../../lib/demo-profile";
import { formatInt, formatUsd } from "../../../lib/leaderboard";
import { readComplexity } from "../../../lib/profile-complexity";
import { trustSignalMark, trustSignalMetric, trustSignalTitle, trustSignalWindow } from "../../../lib/profile-trust";
import { PROVIDERS } from "../../../../../adapters/src/index";
import { vibeColor, vibeLabel } from "../../../../../core/src/vibe-categories";
import { createConsoleTelemetry } from "../../../../../core/src/telemetry";
import {
  CategoryMix,
  DemoBanner,
  LockedPanels,
  MixRow,
  SignalProgress,
  StatCards,
  TrustRow,
  UsagePanel,
  type MixBar,
} from "./panels";
import { ProfileTop } from "./profile-top";
import { VibeHexagonInstrument } from "./profile-hexagon";
import { ProfileDeck } from "./profile-deck";
import { ModelRoster, buildRoster, isMediaCategory } from "./profile-roster";
import { ModuleSummaries, moduleCardCount } from "./profile-ecosystem";
import { OwnerVisibility } from "./profile-visibility-ui";
import { EmbedBridge, MotionGovernor } from "./profile-runtime";
import { buildInsights, buildProviderMix, buildTraitLevels } from "./profile-page-data";
import { DemoViewSwitch, deckTabs, demoVisibility, dropDollarLines, pillFor, topBand, type HeroMetric, type HeroState, type ProfileViewOptions } from "./profile-layout";
import { C0vibeBand } from "./profile-cta";
import { SyncRhythm, GitHubContributions } from "./profile-heatmap";
import { TokenBreakdown, Delegation } from "./profile-tokens";
import { OrchestrationHours } from "./profile-orchestration";
import { ViberIdentity } from "./profile-identity";
import { ProfileRankings } from "./profile-rankings";
import { fetchCategoryRanks } from "../../../lib/leaderboard-cached";
import { InfographicBoard } from "./profile-board";
import { ToolbarDock } from "./profile-toolbar";
import { SkillSignals } from "./profile-signals";
import { computeProfileSignals } from "../../../lib/profile-signals";
import { FlipToC0vibe } from "./profile-flip";
import { UsageTelemetry } from "./profile-telemetry";
import { buildTelemetryModel } from "./profile-telemetry-model";
import { ProfileReadout } from "./profile-readout";
import {
  ModelsByCost,
  NativeOutputLedger,
  AGENT_NAME,
  buildModelUsage,
  buildNativeLedgerRows,
  buildProfileBoardData,
  buildProfileChartSeries,
  buildToolBrands,
  canonicalProvider,
  canonicalToolBrandId,
  importLabel,
  formatNativeCounts,
  summarizeUsageDays,
  type ProfilePanel,
} from "./profile-useful-data";
import "./profile.css";
import "./profile-readout.css";
import "./profile-hero.css";
import "./profile-heatmap.css";
import "./profile-tokens.css";
import "./profile-signals.css";
import "./profile-identity.css";
import "./profile-infographic.css";
import "./profile-orchestration.css";
import "./profile-telemetry.css";
import "./profile-useful-data.css";
import "./profile-accessibility.css";
import "./profile-4k.css";
import "./profile-rankings.css";
import "./profile-top.css";

// The two C0VIBE doors on every profile: a free account, and the device-auth flow that
// migrates a CLI-uploaded (self-reported) board onto that account as attested.
const C0VIBE_JOIN_HREF = "https://c0vibe.app";
const C0VIBE_MIGRATE_HREF = "/cli-login";

export const revalidate = 60;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// One profile fetch per request, shared by generateMetadata and the page.
// The bundled demo profile renders the full dashboard without touching the DB.
const loadProfile = cache(async (handle: string) => {
  if (handle === DEMO_HANDLE) return buildDemoProfile();
  // Rows are cached for a minute (lib/profile-public), so a per-request view repeats no query.
  const profile = await loadProfileRows(handle);
  return profile;
});

function fmtDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return "unknown";
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

function shareLabel(usd: number, total: number): string {
  if (total <= 0 || usd <= 0) return "0";
  const share = (usd / total) * 100;
  return share < 1 ? "<1" : String(Math.round(share));
}

function providerLabel(id: string): string {
  return importLabel(id) ?? PROVIDERS.find((d) => d.id === id)?.label ?? id;
}

function compactNumber(value: number): string {
  return new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
}

function primaryCategory(id: string): string {
  return importLabel(id) ? "coding" : PROVIDERS.find((d) => d.id === canonicalProvider(id) || d.id === id)?.categories[0] ?? "other";
}

export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  if (handle === DEMO_HANDLE) {
    return {
      title: "demo — sample profile · VibeUsage",
    };
  }
  const profile = await loadProfile(handle);
  if (!profile) return {};
  const read = readComplexity(profile, PROVIDERS);
  return {
    title: `${profile.handle} — ${read.identity.label} · VibeUsage`,
  };
}
// Category placements load independently: a rejection degrades to no rankings panel, never a crash. fetchRanks injected for testability, mirroring loadBoard(sp, fetch).
export const loadCategoryRanks = (handle: string, fetchRanks: (h: string) => ReturnType<typeof fetchCategoryRanks>) => fetchRanks(handle).catch((error) => { createConsoleTelemetry().addBreadcrumb("profile.rankings.fallback", { area: "web.profile.optional-data", message: error instanceof Error ? error.message : String(error) }, "warn"); return []; });

export default async function Profile({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  return renderProfile({ handle });
}

export async function renderProfile({ handle, pass = null, theme = "dark", embed = false, demoAs = "everyone", axis = null }: ProfileViewOptions) {
  const isDemo = handle === DEMO_HANDLE;
  const profile = await loadProfile(handle);
  if (!profile) notFound();

  // What this viewer may see; a block they may not see is never built below.
  const visibility = isDemo ? demoVisibility(demoAs) : await loadVisibility(profile.handle, pass);
  const can = visibility.sections;
  const isOwner = visibility.tier === "owner";
  if (!can.profile_public && !isOwner) notFound();
  const showCost = can.cost_value;
  // `shown` is what any dollar-bearing chart or prop may read: amounts are zero unless the owner
  // shares cost. Identity reads (tier, archetype, hexagon) use the full rows and output no amount.
  const shown = showCost ? profile : stripCost(profile);

  const categoryRanks = isDemo || !can.leaderboard_rank ? [] : await loadCategoryRanks(profile.handle, fetchCategoryRanks);

  const read = readComplexity(profile, PROVIDERS);
  const { facts, reveal } = read;
  const tierRaw = profile.latest?.tier ?? "self_reported";
  const usageTier = tierRaw === "verified" || tierRaw === "attested" ? tierRaw : "self_reported";
  const byUsd = profile.providers.slice().sort((a, b) => b.usd - a.usd);

  // Per-tool statements attach to their chip by the SAME fold buildToolBrands keys a brand with — the
  // shared canonicalToolBrandId helper (tool alias, then -web merge) — so a viber's own words land on
  // the right brand. When several raw tool ids fold onto one brand the winner is deterministic: a raw
  // id exactly equal to the brand id wins, otherwise the lexicographically-first raw id does. Rows are
  // sorted by tool_id so first-seen holds, and an already-set brand is only overwritten by an exact-id row.
  const statementByBrandId = new Map<string, string>();
  for (const s of (profile.toolStatements ?? []).slice().sort((a, b) => a.toolId.localeCompare(b.toolId))) {
    const brandId = canonicalToolBrandId(s.toolId);
    if (!statementByBrandId.has(brandId) || s.toolId === brandId) statementByBrandId.set(brandId, s.statement);
  }
  // Per-tool DEEP STATS for the My Tools dock — from providerDays + providerModels already on the
  // profile, folded by the SAME canonicalToolBrandId the chips key by (no fetch, no fabrication).
  const deepAcc = new Map<string, { ops: number; usd: number; byDay: Map<string, number>; active: Set<string>; models: Map<string, number> }>();
  const accFor = (id: string) => deepAcc.get(id) ?? deepAcc.set(id, { ops: 0, usd: 0, byDay: new Map(), active: new Set(), models: new Map() }).get(id)!;
  for (const r of shown.providerDays) {
    const a = accFor(canonicalToolBrandId(r.provider));
    a.ops += r.ops; a.usd += r.usd; a.byDay.set(r.date, (a.byDay.get(r.date) ?? 0) + r.ops);
    if (r.ops > 0 || r.usd > 0 || r.credits > 0) a.active.add(r.date);
  }
  for (const r of profile.providerModels) { const m = accFor(canonicalToolBrandId(r.provider)).models; m.set(r.model, (m.get(r.model) ?? 0) + r.ops); }
  const brands = buildToolBrands(shown, byUsd).map((brand) => {
    const a = deepAcc.get(brand.id);
    const active = a ? [...a.active].sort() : [];
    return { ...brand, statement: statementByBrandId.get(brand.id), deep: a ? {
      ops: a.ops, usd: a.usd, activeDays: active.length, firstDay: active[0] ?? null, lastDay: active.at(-1) ?? null,
      topModel: [...a.models.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]?.[0] ?? null,
      models: a.models.size,
      daily: [...a.byDay.entries()].sort((x, y) => x[0].localeCompare(y[0])).slice(-90).map(([day, ops]) => ({ day, ops })),
      nativeCounts: formatNativeCounts((profile.nativeMetrics ?? []).filter((m) => canonicalToolBrandId(m.provider) === brand.id)) || undefined,
    } : undefined };
  });
  const chartSeries = buildProfileChartSeries(shown);
  const modelUsage = showCost && can.models_coding ? buildModelUsage(profile.providerModels) : [];
  const nativeLedger = can.models_media ? buildNativeLedgerRows(profile.nativeMetrics ?? []) : [];

  // The headline stat cards carry NON-money values — money is not the flex (it lives in the Signal
  // read reference box and the token panels). These say what the viber has done and how broadly:
  // output, consistency, toolchain breadth, creative range. Each card is tinted its own accent.
  const commits = Number(
    (profile.trustSignals.find((s) => s.kind === "github_activity") as { totalContributions?: number } | undefined)?.totalContributions ?? 0,
  );
  const activeDays = profile.usageDays.filter((day) => day.ops > 0 || day.usd > 0 || day.credits > 0).length;
  const cards = [
    commits > 0
      ? {
          label: "commits shipped",
          mark: "commits" as const,
          value: formatInt(commits),
          sub: "git, last year",
          accent: "#36e39b",
        }
      : {
          label: "operations",
          mark: "ops" as const,
          value: formatInt(facts.ops),
          sub: `across ${facts.providers} sources`,
          accent: "#2ee8d6",
        },
    {
      label: "days active",
      mark: "days" as const,
      value: String(activeDays),
      sub: `since ${fmtDate(profile.usageDays[0]?.date ?? profile.created_at)}`,
      accent: "#9f7cff",
    },
    {
      label: "sources",
      mark: "sources" as const,
      value: String(facts.providers),
      sub: "AI tools tracked",
      accent: "#ff9e64",
    },
    {
      label: "disciplines",
      mark: "disciplines" as const,
      value: String(facts.categories),
      sub: read.identity.label.toLowerCase(),
      accent: vibeColor(read.identity.topCategory),
    },
  ];

  // Cost panels only: the provider mix and the insight rows are dollar reads.
  const mix = buildProviderMix(byUsd, providerLabel, primaryCategory);
  const insights = buildInsights(profile, facts, fmtDate);

  // Specialization ranks by creation ACTIVITY (ops/generations), not spend, so a
  // creator's real work surfaces: a thousand image gens on a flat media subscription
  // would vanish under dollar-ranking, yet it is exactly what the viber makes. This
  // matches the ops-weighted identity read. usd rides along as context in the label.
  //
  // Categories come from each record's OWN category (profile.categories) so one provider
  // (Higgsfield) splits across AI Image / Video / 3D — a provider-primary rollup cannot.
  // Older submissions predate that aggregate: fall back to the provider-primary rollup so
  // their profiles still render.
  const categorySource = profile.categories.length > 0
    ? profile.categories.map((c) => ({ id: c.category, ops: c.ops, credits: c.credits, usd: c.usd }))
    : (() => {
        const ops = new Map<string, number>();
        const credits = new Map<string, number>();
        const usd = new Map<string, number>();
        for (const p of profile.providers) {
          const category = primaryCategory(p.provider);
          ops.set(category, (ops.get(category) ?? 0) + p.ops);
          credits.set(category, (credits.get(category) ?? 0) + p.credits);
          usd.set(category, (usd.get(category) ?? 0) + p.usd);
        }
        return [...ops.entries()].map(([id, o]) => ({
          id,
          ops: o,
          credits: credits.get(id) ?? 0,
          usd: usd.get(id) ?? 0,
        }));
      })();
  const opsTotal = categorySource.reduce((sum, c) => sum + c.ops, 0);
  const categories = categorySource
    .filter((c) => c.ops > 0)
    .sort((a, b) => b.ops - a.ops)
    .map((c): MixBar => ({
      id: c.id,
      label: vibeLabel(c.id),
      amount: showCost
        ? `${formatInt(c.ops)} ops · ${formatInt(c.credits)} cr · ${formatUsd(c.usd)} · ${shareLabel(c.ops, opsTotal)}%`
        : `${formatInt(c.ops)} ops · ${shareLabel(c.ops, opsTotal)}%`,
      share: opsTotal > 0 ? (c.ops / opsTotal) * 100 : 0,
    }));

  const trustChips = profile.trustSignals.map((signal) => ({
    mark: trustSignalMark(signal),
    title: trustSignalTitle(signal),
    metric: trustSignalMetric(signal),
    window: trustSignalWindow(signal),
    note: signal.note,
  }));

  // Hero identity, C0LINK-style: the wash and sigil take the viber's OWN top-discipline
  // colour, every discipline gets a pill (an all-rounder is shown as the full set, never
  // collapsed), and the quick-state rail carries facts the stat cards don't: the headline
  // operation count, the busiest source, and the model they actually reach for.
  const heroAccent =
    read.identity.kind === "allrounder" ? "#2ee8d6"
      : read.identity.kind === "forming" ? "#ffc64d"
        : vibeColor(read.identity.topCategory);

  // Rank the state rail by SPEND, not op-count. Op-count made a cheap high-volume model (haiku)
  // read as the "top model" and a high-message source outrank the one that actually cost the most;
  // spend is the honest headline and it stays consistent with the money everywhere else.
  const topSource = byUsd[0] ? providerLabel(byUsd[0].provider) : "—";
  const compactUsd = (n: number) => {
    const magnitude = Math.abs(n);
    const sign = n < 0 ? "-" : "";
    if (magnitude >= 1_000_000) return `${sign}$${(magnitude / 1_000_000).toFixed(1)}m`;
    if (magnitude >= 1_000) return `${sign}$${(magnitude / 1_000).toFixed(1)}k`;
    return formatUsd(n);
  };
  const exactOps = Math.round(facts.ops).toLocaleString("en-US");
  const heroState: HeroState[] = [
    { label: "signal", value: read.tier },
    ...(profile.rank
      ? [{ label: "global rank", value: `#${profile.rank}` }]
      : [{ label: "estimated ops", value: compactNumber(facts.ops), title: `${exactOps} reconstructed operations` }]),
    { label: "disciplines", value: String(facts.categories) },
    { label: "top source", value: topSource },
  ];
  // Hero metric order is user-specified (2026-07-15): days first, then tokens (billions), then
  // disciplines/sources, then the API-equivalent cost estimate last — money is never the lead.
  const tokensB = (profile.totalTokens ?? 0) / 1e9;
  const heroMetrics: HeroMetric[] = [
    {
      label: "Active days",
      value: formatInt(facts.days),
      note: "days with tracked usage",
      title: `${formatInt(facts.days)} days with at least one tracked AI operation`,
    },
    tokensB >= 0.1
      ? {
          label: "Tokens processed",
          value: tokensB >= 100 ? `${Math.round(tokensB)}B` : `${tokensB.toFixed(1)}B`,
          note: "measured coding tokens, all types",
          title: `${formatInt(Math.round(profile.totalTokens ?? 0))} tokens — input, output, cache read and cache creation, measured at source`,
        }
      : {
          label: "Estimated operations",
          value: compactNumber(facts.ops),
          note: "reconstructed from usage records",
          title: `${exactOps} reconstructed operations`,
        },
    {
      label: "Disciplines / sources",
      value: `${facts.categories} / ${facts.providers}`,
      note: "creative range × toolset breadth",
      title: `${facts.categories} disciplines (coding, image, video, …) across ${facts.providers} tracked sources`,
    },
    ...(showCost ? [{
      label: "API-equivalent cost",
      value: compactUsd(facts.usd),
      note: `${formatUsd(facts.usd)} reference value, not a bill`,
      title: "What this usage would cost at published API list prices without a subscription — an estimate for scale, not money spent",
    }] : []),
  ];
  const activity = summarizeUsageDays(profile.usageDays, new Date());
  const totalCredits = profile.latest?.total_credits ?? profile.providers.reduce((sum, provider) => sum + provider.credits, 0);
  if (activity.currentStreak > 0) {
    heroMetrics.push({
      label: "Current streak",
      value: formatInt(activity.currentStreak),
      note: "consecutive active days",
      title: `${formatInt(activity.currentStreak)} consecutive days ending on the most recent tracked usage day`,
    });
  }
  if (activity.lastActive && activity.showLastActive) {
    heroMetrics.push({
      label: "Last active",
      value: fmtDate(activity.lastActive),
      note: "most recent tracked usage",
      title: `Last tracked usage was ${fmtDate(activity.lastActive)}`,
    });
  }
  if (showCost && totalCredits > 0) { // credits are what a provider bills in: shown only with cost
    heroMetrics.push({
      label: "Credits burned",
      value: formatInt(totalCredits),
      note: "native provider credits",
      title: `${formatInt(totalCredits)} provider credits burned`,
    });
  }
  // A viber's own bio (set with `npx vibetrack profile --bio`), shown below the sources. Empty for
  // most profiles today, which surfaces the "add a bio" affordance instead.
  const userBio = (profile.bio ?? "").trim();


  const showProviderMix = reveal.providerMix && mix.rows.length > 0;
  // The real GitHub contribution graph, whenever the viber's CLI captured it. Always shown when
  // present (not tier-gated) — it is the viber's own git, and it reads as activity evidence, kept
  // deliberately distinct from AI spend. Never affects spend, ops, credits, or the signal score.
  const githubSignal = profile.trustSignals.find(
    (s): s is Extract<typeof s, { kind: "github_activity" }> =>
      s.kind === "github_activity" && Array.isArray(s.days) && s.days.length > 0,
  );
  const latestRead = buildTelemetryModel(profile.usageDays, chartSeries, 30, "usd");
  const readoutCategory = categories[0]
    ? { label: categories[0].label, share: categories[0].share }
    : null;
  const locked: Array<{ name: string; unlock: string }> = [];
  if (!reveal.chart) locked.push({ name: "usage over time", unlock: "unlocks after a week of history" });
  if (!reveal.insights) locked.push({ name: "usage insights", unlock: "unlocks at spark" });
  if (!reveal.categoryMix) locked.push({ name: "specialization", unlock: "unlocks at current" });
  if (!reveal.rhythm) locked.push({ name: "sync rhythm", unlock: "unlocks at surge" });
  // Lower tiers lead with the CTA and a teaser of what deepens next; Surge/Supernova lead with data.
  const climbing = read.tier === "ember" || read.tier === "spark" || read.tier === "current";


  // ---- Layout: a top band, then a deck of sections (founder order 2026-11-27) ----------------
  // One band on top (identity, Vibe Hexagon, headline numbers). Every other panel is registered
  // below and arranged into tabs by profile-layout.tsx. Panels keep their data; this regroups it.
  const panels: ProfilePanel[] = [];
  const add = (group: string, span: ProfilePanel["span"], node: ReactNode) => {
    panels.push({ key: (node as { key?: string }).key ?? group, group, span, node });
  };
  const pill = (section: Parameters<typeof pillFor>[1]) => pillFor(visibility, section, !embed);

  const { traits, opsCompact, specs } = buildProfileBoardData({
    profile: shown,
    categories,
    categorySource: showCost ? categorySource : categorySource.map((c) => ({ ...c, usd: 0 })),
    facts,
    userBio,
  });
  if (!showCost) dropDollarLines(specs);

  const signals = computeProfileSignals(profile);
  const traitLevels = buildTraitLevels(profile.categories);

  const rosterBase = {
    categoryOf: (row: (typeof profile.providerModels)[number]) => String(row.category ?? primaryCategory(row.provider)),
    label: (id: string) => vibeLabel(id),
    color: (id: string) => vibeColor(id),
    formatCost: showCost ? formatUsd : undefined,
  };
  const codingRoster = can.models_coding ? buildRoster(shown.providerModels, { ...rosterBase, media: false }) : [];
  const mediaRoster = can.models_media ? buildRoster(shown.providerModels, { ...rosterBase, media: true }) : [];
  // Tool logos ride with the models of their kind: a media tool is only shown with media models.
  const dockBrands = brands.filter((brand) => (isMediaCategory(primaryCategory(brand.id)) ? can.models_media : can.models_coding));
  if (codingRoster.length) {
    add("usage", "full", <ModelRoster title={t("profile.models.title", "Coding models")} sub={t("profile.models.sub", "ranked by share of operations in each discipline")} groups={codingRoster} key="roster-coding" />);
  }
  if (dockBrands.length) add("hero", "full", <ToolbarDock brands={dockBrands} handle={profile.handle} key={can.models_coding ? "toolbar" : "toolbar-media"} />);
  if (can.models_coding) add("hero", "full", <InfographicBoard traits={traits} specs={specs} key="board" />);
  if (modelUsage.length > 0) add("usage", "full", <ModelsByCost rows={modelUsage} key="models-by-cost" />);
  if (mediaRoster.length) {
    add("usage", "full", <ModelRoster title={t("profile.media.title", "Media models")} sub={t("profile.media.sub", "image, video, audio, music and 3D, ranked by share of generations")} groups={mediaRoster} key="roster-media" />);
  }
  if (nativeLedger.length > 0) add("usage", "full", <NativeOutputLedger rows={nativeLedger} key="native-output-ledger" />);
  // Token breakdown (input/output/cache) + cross-provider delegation — the SMOA orchestration
  // surface. Both are additive aggregates; shown only when the upload carried them.
  const tokenBreakdown = can.models_coding ? profile.tokenBreakdown ?? [] : [];
  if (tokenBreakdown.some((row) => row.scope === "total")) {
    add("usage", "half", <TokenBreakdown breakdown={tokenBreakdown} totalTokens={profile.totalTokens ?? 0} key="tokens" />);
  }
  const agents = can.models_coding ? shown.agents ?? [] : [];
  if (agents.length > 0) {
    add("usage", "half", <Delegation agents={agents} crossProviderDays={profile.crossProviderDays ?? 0} activeDays={facts.days} key="delegation" />);
  }

  if (can.skills) {
    add("hero", "full",
      <ViberIdentity signals={signals} opsValue={opsCompact} traitLevels={traitLevels} key="identity" />);
    // The Signal read: measured skill signals + the reframed API-equivalent cost.
    add("overview", "full", <SkillSignals signals={signals} apiCost={formatUsd(facts.usd)} showCost={showCost} key="signals" />);
    // Local derived orchestration evidence, shown only when the upload carried a usable trace.
    if (profile.orchestration && profile.orchestration.activityHours > 0) {
      add("overview", "full", <OrchestrationHours orch={profile.orchestration} key="orchestration" />);
    }
    // Specialization ranks by operations, which are reconstructed from token volume (logs are pruned)
    // — flag it so the ops numbers read as estimates, not exact counts.
    if (reveal.categoryMix) add("who", "full", <CategoryMix rows={categories} sub={`${read.identity.label} · ops est.`} key="categories" />);
  }

  const moduleCount = moduleCardCount(visibility.signals);
  if (isOwner || moduleCount > 0) {
    add("modules", "full",
      <ModuleSummaries signals={visibility.signals} owner={isOwner} key="modules"
        pills={isOwner ? { c0bench: pill("c0bench"), c0proxy: pill("c0proxy"), c0fleet: pill("c0fleet") } : undefined} />);
  }

  if (can.activity_timeline) {
    if (reveal.chart) add("usage", "full", <UsagePanel days={shown.usageDays} providers={chartSeries} showCost={showCost} key="usage" />);
    if (reveal.rhythm) {
      const heatDays = profile.usageDays.map((d) => ({ date: d.date, ops: d.ops, usd: d.usd }));
      add("hero", "full", <SyncRhythm days={showCost ? heatDays : spendPercentiles(heatDays)} unit={showCost ? "usd" : "level"} key="rhythm" />);
    }
    if (githubSignal) {
      add("hero", "full",
        <GitHubContributions handle={githubSignal.handle} total={githubSignal.totalContributions} days={githubSignal.days ?? []} key="github" />);
    }
    if (reveal.chart) add("usage", "full", <UsageTelemetry days={shown.usageDays} providers={chartSeries} showCost={showCost} key="telemetry" />);
    if (showCost) {
      const through = fmtDate(latestRead?.current.at(-1)?.date ?? profile.latest?.created_at ?? profile.created_at);
      add("hero", "full",
        <ProfileReadout handle={profile.handle} model={latestRead} category={readoutCategory} trust={tierRaw} hasGitHubEvidence={Boolean(githubSignal)} through={through} key="readout" />);
      if (showProviderMix || reveal.insights) {
        add("usage", "full", <MixRow mix={showProviderMix ? mix : null} insights={reveal.insights ? insights : null} key="mix" />);
      }
    }
  }

  if (categoryRanks.length) add("hero", "full", <ProfileRankings ranks={categoryRanks} showCost={showCost} key="rankings" />);
  add("overview", "full", <SignalProgress tier={read.tier} progress={read.progress} key="progress" />);
  if (can.headline_stats) add("overview", "full", <StatCards cards={cards} key="stats" />);
  if (reveal.trust) add("who", "full", <TrustRow tier={usageTier} signals={trustChips} key="trust" />);
  if (climbing && locked.length) {
    add("join", "full", <LockedPanels note="more panels unlock as your data deepens" items={locked} key="locked" />);
  }

  // ---- top band ----
  const hexagon = can.hexagon
    ? buildVibeHexagon(profile, {
        showCodingModels: can.models_coding,
        showMediaModels: can.models_media,
        categoryLabel: (id) => vibeLabel(id).replace(/^AI\s+/i, ""),
        agentLabel: (id) => AGENT_NAME[id] ?? providerLabel(id),
      })
    : null;
  const rankState = can.leaderboard_rank ? heroState.find((row) => row.label === "global rank") : undefined;
  const top = topBand({
    metrics: heroMetrics,
    showStats: can.headline_stats,
    rank: rankState?.value,
    streak: activity.currentStreak,
    lastTracked: activity.lastActive ? fmtDate(activity.lastActive) : null,
    firstTracked: fmtDate(profile.usageDays[0]?.date ?? profile.created_at),
    fresh: activity.lastActive ? Date.now() - Date.parse(`${activity.lastActive}T00:00:00Z`) < 8 * 86_400_000 : false,
  });
  const count = (groups: typeof codingRoster) => (groups.length ? String(groups.reduce((sum, group) => sum + group.rows.length, 0)) : undefined);
  const tabs = deckTabs({
    panels,
    visibility,
    interactivePills: !embed,
    counts: {
      models: count(codingRoster),
      media: count(mediaRoster),
      modules: moduleCount ? String(moduleCount) : undefined,
      activity: can.headline_stats ? `${formatInt(facts.days)} d` : undefined,
      standing: rankState?.value,
    },
  });

  return (
    <div className="vu-root" data-vu-theme={theme} data-vu-reader={isDemo ? undefined : usageReaderKind()}>
      {embed ? <EmbedBridge fit={embed === "fit"} /> : null}
      <MotionGovernor />
      <section className="vprofile">
        {embed ? null : (
          <a className="vprofile-back" href="/">
            <span aria-hidden="true">&#8592;</span> Leaderboard
          </a>
        )}
        {isDemo ? <DemoBanner key="demo" /> : null}
        {isDemo && !embed ? <DemoViewSwitch tier={visibility.tier} /> : null}
        {embed || (isDemo && !isOwner) ? null : (
          <OwnerVisibility handle={profile.handle} tier={visibility.tier} mode={isDemo ? "demo" : "live"} audiences={visibility.audiences} />
        )}
        <ProfileTop
          handle={profile.handle} accent={heroAccent} bio={userBio} embed={Boolean(embed)}
          identity={read.identity.label}
          identityVerified={Boolean(profile.identityVerified)}
          identityProvider={profile.identityProvider}
          signalTier={read.tier}
          signalHint={read.hint}
          tierChip={tierRaw} pulse={top.pulse} metrics={top.metrics}
          hexagon={hexagon ? <VibeHexagonInstrument hexagon={hexagon} accent={heroAccent} initialAxis={axis} /> : null}
          hexagonPill={pill("hexagon")} metricsPill={pill("headline_stats")} profilePill={pill("profile_public")}
        />
        <ProfileDeck tabs={tabs} />
        {/* A migrated (account-linked) profile carries the door to its C0VIBE face: the cube flip. */}
        {profile.accountLinked && !embed ? <FlipToC0vibe handle={profile.handle} key="flip" /> : null}
        {embed ? null : (
          <C0vibeBand
            handle={profile.handle} joinHref={C0VIBE_JOIN_HREF} migrateHref={C0VIBE_MIGRATE_HREF} providerCount={PROVIDERS.length}
            accountLinked={Boolean(profile.accountLinked)}
            identityVerified={Boolean(profile.identityVerified)}
            identityProvider={profile.identityProvider}
            key="cta"
          />
        )}
      </section>
    </div>
  );
}
