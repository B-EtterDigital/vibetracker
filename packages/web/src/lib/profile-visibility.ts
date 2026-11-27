// Per-section visibility for a public profile.
//
// Contract v1, agreed with the C0VIBE in-app Settings (2026-11-27). One store and one resolver
// live in the shared Supabase project (migration owned by C0X):
//
//   vibetracker_visibility_resolve(p_handle text, p_pass uuid default null) returns jsonb
//     { v: 1, handle, tier: "owner" | "friends_card" | "everyone",
//       sections: { <SectionKey>: boolean, … all 12 },
//       signals:  { c0bench?: {…}, c0proxy?: {…}, c0fleet?: {…} },   // only what this viewer may see
//       audiences?: { <SectionKey>: Audience, … }                    // owner tier only
//     }
//
// The web never reads the stored map. It asks the resolver what this viewer may see and strips
// everything else on the server, so a hidden section cannot reach the browser. While the resolver
// is not installed nobody has saved a choice, so the documented defaults apply at the public
// tier. A resolver that is installed and fails, or answers something unreadable, shows nothing:
// an owner may have hidden the profile, and a default would put it back on the web.

import { t } from "./i18n.ts";
import { storeFunctionMissing } from "./store-missing.ts";

export const SECTION_KEYS = [
  "profile_public",
  "hexagon",
  "headline_stats",
  "cost_value",
  "models_coding",
  "models_media",
  "skills",
  "c0bench",
  "c0proxy",
  "c0fleet",
  "activity_timeline",
  "leaderboard_rank",
] as const;

export type SectionKey = (typeof SECTION_KEYS)[number];
export type Audience = "everyone" | "friends_card" | "none";
export type ViewerTier = "owner" | "friends_card" | "everyone";
export type VisibilityMap = Record<SectionKey, Audience>;
export type SectionAccess = Record<SectionKey, boolean>;

export const AUDIENCES: readonly Audience[] = ["everyone", "friends_card", "none"];

// Missing key = this default. Money and the three module summaries are opt-in; the rest matches
// what a public profile has always shown.
export const DEFAULT_VISIBILITY: VisibilityMap = {
  profile_public: "everyone",
  hexagon: "everyone",
  headline_stats: "everyone",
  cost_value: "none",
  models_coding: "everyone",
  models_media: "everyone",
  skills: "everyone",
  c0bench: "none",
  c0proxy: "none",
  c0fleet: "none",
  activity_timeline: "everyone",
  leaderboard_rank: "everyone",
};

const STRICTNESS: Record<Audience, number> = { everyone: 0, friends_card: 1, none: 2 };

function isSectionKey(value: string): value is SectionKey {
  return (SECTION_KEYS as readonly string[]).includes(value);
}

// Unknown value = "none": a typo can only ever hide more.
export function normalizeAudience(value: unknown): Audience {
  return value === "everyone" || value === "friends_card" || value === "none" ? value : "none";
}

// Fill a stored (possibly partial) map with defaults and drop unknown keys.
export function completeVisibility(stored: unknown): VisibilityMap {
  const out: VisibilityMap = { ...DEFAULT_VISIBILITY };
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
      if (isSectionKey(key)) out[key] = normalizeAudience(value);
    }
  }
  return out;
}

// The master switch caps every section: the stricter of the two wins.
export function effectiveAudiences(map: VisibilityMap): VisibilityMap {
  const master = map.profile_public;
  const out = { ...map };
  for (const key of SECTION_KEYS) {
    if (STRICTNESS[master] > STRICTNESS[out[key]]) out[key] = master;
  }
  return out;
}

export function accessFor(map: VisibilityMap, tier: ViewerTier): SectionAccess {
  const effective = effectiveAudiences(map);
  const out = {} as SectionAccess;
  for (const key of SECTION_KEYS) {
    const audience = effective[key];
    out[key] = tier === "owner"
      || audience === "everyone"
      || (audience === "friends_card" && tier === "friends_card");
  }
  return out;
}

// ---- module summaries (aggregates only) -----------------------------------------------------

export interface C0benchSignal {
  runs?: number; lanes?: number; deliveredLanes?: number; models?: number;
  gateResults?: number; publishedShares?: number; measuredAt?: string;
}
export interface C0proxySignal {
  models?: number; providers?: number; requests30d?: number; cachedSharePct?: number; measuredAt?: string;
}
export interface C0fleetSignal {
  machines?: number; computers?: number; servers?: number; cores?: number;
  platforms?: string[]; measuredAt?: string;
}
export interface ModuleSignals {
  c0bench?: C0benchSignal;
  c0proxy?: C0proxySignal;
  c0fleet?: C0fleetSignal;
}

// Only generic operating-system names may be shown. Anything else is dropped, so a host name or
// address can never slip through this field even if an upload were wrong.
const PLATFORM_LABELS: Readonly<Record<string, string>> = {
  linux: "Linux", darwin: "macOS", macos: "macOS", mac: "macOS", win32: "Windows", windows: "Windows",
  android: "Android", ios: "iOS", freebsd: "FreeBSD",
};

function count(value: unknown, max = 1e12): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max
    ? Math.round(value)
    : undefined;
}

function isoDate(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

// A reading that is absent stays absent. Nothing here invents a zero.
function compact<T extends object>(shape: T): T | undefined {
  const entries = Object.entries(shape).filter(([key, value]) =>
    value !== undefined && key !== "measuredAt" && !(Array.isArray(value) && value.length === 0));
  if (entries.length === 0) return undefined;
  return Object.fromEntries(Object.entries(shape).filter(([, value]) =>
    value !== undefined && !(Array.isArray(value) && value.length === 0))) as T;
}

export function sanitizeSignals(raw: unknown, access: SectionAccess): ModuleSignals {
  const root = record(raw);
  if (!root) return {};
  const out: ModuleSignals = {};

  const bench = access.c0bench ? record(root.c0bench) : null;
  if (bench) {
    out.c0bench = compact<C0benchSignal>({
      runs: count(bench.runs), lanes: count(bench.lanes), deliveredLanes: count(bench.deliveredLanes),
      models: count(bench.models), gateResults: count(bench.gateResults),
      publishedShares: count(bench.publishedShares), measuredAt: isoDate(bench.measuredAt),
    });
  }
  const proxy = access.c0proxy ? record(root.c0proxy) : null;
  if (proxy) {
    out.c0proxy = compact<C0proxySignal>({
      models: count(proxy.models), providers: count(proxy.providers), requests30d: count(proxy.requests30d),
      cachedSharePct: count(proxy.cachedSharePct, 100), measuredAt: isoDate(proxy.measuredAt),
    });
  }
  const fleet = access.c0fleet ? record(root.c0fleet) : null;
  if (fleet) {
    const platforms = Array.isArray(fleet.platforms)
      ? [...new Set(fleet.platforms
          .map((p) => (typeof p === "string" ? PLATFORM_LABELS[p.trim().toLowerCase()] : undefined))
          .filter((p): p is string => Boolean(p)))].slice(0, 6)
      : [];
    out.c0fleet = compact<C0fleetSignal>({
      machines: count(fleet.machines), computers: count(fleet.computers), servers: count(fleet.servers),
      cores: count(fleet.cores), platforms, measuredAt: isoDate(fleet.measuredAt),
    });
  }
  for (const key of ["c0bench", "c0proxy", "c0fleet"] as const) {
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

// ---- resolver -------------------------------------------------------------------------------

export interface ResolvedVisibility {
  tier: ViewerTier;
  sections: SectionAccess;
  signals: ModuleSignals;
  // Owner only: the effective audience per section, for the pill beside each block.
  audiences: VisibilityMap | null;
  // "defaults" = the resolver is not installed, so the documented defaults were applied.
  // "closed" = the resolver failed or could not be read; every section is hidden.
  source: "resolver" | "defaults" | "closed" | "demo";
}

export function defaultResolution(): ResolvedVisibility {
  return {
    tier: "everyone",
    sections: accessFor(DEFAULT_VISIBILITY, "everyone"),
    signals: {},
    audiences: null,
    source: "defaults",
  };
}

// Nothing is visible. Used when saved choices may exist and could not be read.
export function closedResolution(): ResolvedVisibility {
  const sections = {} as SectionAccess;
  for (const key of SECTION_KEYS) sections[key] = false;
  return { tier: "everyone", sections, signals: {}, audiences: null, source: "closed" };
}

// Strict reader for the resolver's answer. A missing or non-boolean section reads as hidden.
export function parseResolution(raw: unknown): ResolvedVisibility | null {
  const root = record(raw);
  if (!root) return null;
  const tier: ViewerTier | null =
    root.tier === "owner" || root.tier === "friends_card" || root.tier === "everyone" ? root.tier : null;
  const rawSections = record(root.sections);
  if (!tier || !rawSections) return null;

  const sections = {} as SectionAccess;
  for (const key of SECTION_KEYS) sections[key] = rawSections[key] === true;

  let audiences: VisibilityMap | null = null;
  const rawAudiences = tier === "owner" ? record(root.audiences) : null;
  if (rawAudiences) {
    audiences = {} as VisibilityMap;
    for (const key of SECTION_KEYS) audiences[key] = normalizeAudience(rawAudiences[key]);
  }
  return { tier, sections, signals: sanitizeSignals(root.signals, sections), audiences, source: "resolver" };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function cleanPass(value: unknown): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === "string" && UUID.test(first) ? first.toLowerCase() : null;
}

export type ResolverCall = (args: { p_handle: string; p_pass: string | null }) =>
  Promise<{ data: unknown; error: { message: string; code?: string } | null }>;

export async function resolveVisibility(
  handle: string,
  pass: string | null,
  call: ResolverCall,
  report: (event: string, detail: Record<string, string>) => void,
): Promise<ResolvedVisibility> {
  try {
    const { data, error } = await call({ p_handle: handle.toLowerCase(), p_pass: pass });
    if (error) {
      if (storeFunctionMissing(error)) {
        report("profile.visibility.fallback", { code: error.code ?? "unknown", message: error.message });
        return defaultResolution();
      }
      report("profile.visibility.closed", { code: error.code ?? "unknown", message: error.message });
      return closedResolution();
    }
    const parsed = parseResolution(data);
    if (!parsed) {
      report("profile.visibility.closed", { code: "bad_shape", message: "resolver returned an unreadable answer" });
      return closedResolution();
    }
    return parsed;
  } catch (error) {
    report("profile.visibility.closed", {
      code: "threw",
      message: error instanceof Error ? error.message : String(error),
    });
    return closedResolution();
  }
}

// ---- copy -----------------------------------------------------------------------------------

export function audienceLabel(audience: Audience): string {
  if (audience === "everyone") return t("visibility.audience.everyone", "Everyone");
  if (audience === "friends_card") return t("visibility.audience.friends", "Friends with your card");
  return t("visibility.audience.none", "No one");
}

export function audienceShort(audience: Audience): string {
  if (audience === "everyone") return t("visibility.audience.everyone.short", "Everyone");
  if (audience === "friends_card") return t("visibility.audience.friends.short", "Friends");
  return t("visibility.audience.none.short", "Hidden");
}

export interface SectionCopy { key: SectionKey; label: string; description: string }

export function sectionCopy(): SectionCopy[] {
  return [
    { key: "profile_public", label: t("visibility.section.profile", "Whole profile"),
      description: t("visibility.section.profile.desc", "Your handle, avatar, verified badge, specialty and bio. This setting caps every section below.") },
    { key: "hexagon", label: t("visibility.section.hexagon", "Vibe hexagon"),
      description: t("visibility.section.hexagon.desc", "The six-axis shape at the top and the detail behind each axis.") },
    { key: "headline_stats", label: t("visibility.section.stats", "Headline numbers"),
      description: t("visibility.section.stats.desc", "Active days, tokens, disciplines, sources and streak.") },
    { key: "cost_value", label: t("visibility.section.cost", "Cost figures"),
      description: t("visibility.section.cost.desc", "Every dollar amount and provider credit count, on the profile, in its charts and on the board.") },
    { key: "models_coding", label: t("visibility.section.coding", "Coding models and tools"),
      description: t("visibility.section.coding.desc", "Which coding models and CLIs you use, the token split and your agents.") },
    { key: "models_media", label: t("visibility.section.media", "Media models"),
      description: t("visibility.section.media.desc", "Image, video, audio, music and 3D models, and what they produced.") },
    { key: "skills", label: t("visibility.section.skills", "Skills and craft"),
      description: t("visibility.section.skills.desc", "Your archetype, badges, levels and how you work.") },
    { key: "c0bench", label: t("visibility.section.c0bench", "C0bench"),
      description: t("visibility.section.c0bench.desc", "Counts of benchmark runs, lanes and models tested. No task text.") },
    { key: "c0proxy", label: t("visibility.section.c0proxy", "C0proxy"),
      description: t("visibility.section.c0proxy.desc", "How many models and providers you route across, and the cached share. No logins or keys.") },
    { key: "c0fleet", label: t("visibility.section.c0fleet", "C0fleet"),
      description: t("visibility.section.c0fleet.desc", "How many machines and cores you run. No host names or addresses.") },
    { key: "activity_timeline", label: t("visibility.section.activity", "Activity over time"),
      description: t("visibility.section.activity.desc", "The usage chart, the daily calendar and your GitHub graph.") },
    { key: "leaderboard_rank", label: t("visibility.section.rank", "Leaderboard rank"),
      description: t("visibility.section.rank.desc", "Your global place and your place in each discipline.") },
  ];
}
