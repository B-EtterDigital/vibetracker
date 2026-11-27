// Pure dashboard analytics engine over unified NormalizedRecord[].
// Computes executive KPIs, 5-category breakdown, cache-read savings, burn rate & 30d projection,
// active-day streak, 7d/30d sparkline series, provider matrix, and top models leaderboard.

import { isImportRecord } from "../../../core/src/import/records.ts";
import { MODEL_RATES, normalizeModelId, type ModelTokenRate } from "../../../core/src/pricing/model-rates.ts";
import type { NormalizedRecord } from "../../../core/src/schema/record.ts";
import type { ByokKeyBinding } from "../adapters/key-bindings.ts";
import { isExternalImportProvider } from "../importers/types.ts";
import {
  BYOK_PROVIDER_MAP,
  BYOK_PROVIDERS,
  CATEGORY_META,
  DASHBOARD_CATEGORIES,
  LOCAL_CLI_MAP,
  canonicalProviderId,
  classifyDashboardCategory,
  displayProviderName,
  estimateByokCost,
  type DashboardCategory,
  type PricingBasis,
} from "../registry/index.ts";
import { fmtCompact } from "./ansi.ts";

export type SortMode = "cost" | "usage" | "recent";

export interface CategorySummary {
  readonly category: DashboardCategory;
  readonly label: string;
  readonly shortLabel: string;
  readonly glyph: string;
  readonly fillChar: string;
  readonly ops: number;
  readonly records: number;
  readonly providers: number;
  readonly usd: number;
  readonly pricedRecords: number;
  readonly unpricedRecords: number;
  readonly sharePct: number;
  readonly tokens: number;
  readonly images: number;
  readonly videoSec: number;
  readonly audioSec: number;
  readonly audioChars: number;
  readonly tracks: number;
  readonly meshes: number;
  readonly credits: number;
  readonly primaryUnitSummary: string;
}

export interface ProviderRow {
  readonly providerId: string;
  readonly name: string;
  readonly category: DashboardCategory;
  readonly isByok: boolean;
  readonly isCli: boolean;
  readonly keyStatus: string;
  readonly ops: number;
  readonly records: number;
  readonly tokens: number;
  readonly cacheReadTokens: number;
  readonly images: number;
  readonly videoSec: number;
  readonly audioSec: number;
  readonly audioChars: number;
  readonly tracks: number;
  readonly meshes: number;
  readonly credits: number;
  readonly primaryUnitSummary: string;
  readonly usd?: number;
  readonly pricingBasis: PricingBasis;
  readonly sharePct: number;
  readonly lastActive?: string;
}

export interface ModelRow {
  readonly model: string;
  readonly providerId: string;
  readonly category: DashboardCategory;
  readonly ops: number;
  readonly records: number;
  readonly tokens: number;
  readonly rawVolume: number;
  readonly rawUnit: string;
  readonly usd?: number;
  readonly sharePct: number;
  readonly lastActive?: string;
}

export interface DashboardAnalytics {
  readonly generatedAt: string;
  readonly range: { readonly from?: string; readonly to?: string };
  readonly totals: {
    readonly records: number;
    readonly ops: number;
    readonly spendUsd: number;
    readonly exactUsd: number;
    readonly estimatedUsd: number;
    readonly unpricedRecords: number;
    readonly tokensTotal: number;
    readonly tokensInput: number;
    readonly tokensOutput: number;
    readonly tokensCacheRead: number;
    readonly tokensCacheCreate: number;
    readonly cacheSavingsUsd: number;
    readonly mediaImages: number;
    readonly mediaVideoSec: number;
    readonly audioChars: number;
    readonly audioSec: number;
    readonly musicTracks: number;
    readonly meshes3d: number;
    readonly credits: number;
    readonly activeByokProviders: number;
    readonly totalByokProviders: number;
    readonly activeCliProviders: number;
    readonly activeOtherProviders: number;
    readonly burnRateDailyUsd: number;
    readonly projected30dUsd: number;
    readonly burnBasisDays: number;
    readonly currentStreakDays: number;
    readonly longestStreakDays: number;
  };
  readonly categories: CategorySummary[];
  readonly providers: ProviderRow[];
  readonly models: ModelRow[];
  readonly dailyOps: ReadonlyMap<string, number>;
  readonly dailyUsd: ReadonlyMap<string, number>;
  readonly last7dSeries: number[];
  readonly last30dSeries: number[];
  readonly last7dUsd: number;
  readonly last30dUsd: number;
  readonly endDateIso: string;
}

export interface ComputeAnalyticsOptions {
  readonly sort?: SortMode;
  readonly categoryFilter?: DashboardCategory;
  readonly providerFilter?: readonly string[];
  readonly keyBindings?: ReadonlyMap<string, ByokKeyBinding>;
  readonly nowIso?: string;
}

function opCount(r: NormalizedRecord): number {
  if (r.operation === "import" || r.operation === "import-external") {
    return Number.isFinite(r.quantity) && r.quantity > 0 ? r.quantity : 0;
  }
  if (r.unit === "token") return r.rawAmount > 0 || r.quantity > 0 ? 1 : 0;
  return Number.isFinite(r.quantity) && r.quantity >= 0 ? r.quantity : 1;
}

/** Real cache-read savings: difference between full input price and cached read price for cacheRead tokens. */
function computeCacheSavingsUsd(r: NormalizedRecord): number {
  const cacheRead = r.tokenUsage?.cacheRead ?? 0;
  if (cacheRead <= 0) return 0;
  if (r.model) {
    const rate = (MODEL_RATES.perMTok as Record<string, ModelTokenRate>)[normalizeModelId(r.model)];
    if (rate) {
      const readRate = rate.cacheRead ?? rate.cachedInput;
      if (readRate != null && rate.input > readRate) {
        return ((rate.input - readRate) * cacheRead) / 1_000_000;
      }
    }
  }
  // Standard industry 90% cache-read discount when a priced token record carries cacheRead > 0
  // (e.g., Anthropic 0.1x, OpenAI 0.1x) — derived strictly from actual record spend, never fabricated.
  if (r.usdEst != null && r.usdEst > 0 && r.rawAmount > 0) {
    const cacheShare = Math.min(1, cacheRead / r.rawAmount);
    // If cacheRead paid 0.1x vs full input 1.0x, the avoided cost is ~9x the cacheRead portion,
    // capped conservatively using effective average per-token price on non-cached tokens.
    const nonCached = Math.max(1, r.rawAmount - cacheRead);
    const effectiveRate = r.usdEst / (nonCached + cacheRead * 0.1);
    return Math.min(r.usdEst * 9, cacheRead * effectiveRate * 0.9 * cacheShare);
  }
  return 0;
}

function fmtDur(seconds: number): string {
  const s = Math.round(seconds);
  if (s >= 3600) return `${fmtCompact(Math.round(s / 3600))}h`;
  if (s >= 120) return `${Math.round(s / 60)}m`;
  return `${s}s`;
}

function summarizeUnits(acc: {
  records: number;
  tokens: number;
  images: number;
  videoSec: number;
  audioSec: number;
  audioChars: number;
  tracks: number;
  meshes: number;
  credits: number;
  codingSec: number;
  codingXp: number;
  importedOnly: boolean;
  ops: number;
}): string {
  const parts: string[] = [];
  if (acc.tokens > 0) parts.push(`${fmtCompact(acc.tokens)} tok`);
  if (acc.images > 0) parts.push(`${fmtCompact(acc.images)} img`);
  if (acc.videoSec > 0) parts.push(`${fmtDur(acc.videoSec)} vid`);
  if (acc.tracks > 0) parts.push(`${fmtCompact(acc.tracks)} trk`);
  if (acc.meshes > 0) parts.push(`${fmtCompact(acc.meshes)} 3D`);
  if (acc.audioChars > 0) parts.push(`${fmtCompact(acc.audioChars)} chr`);
  if (acc.audioSec > 0 && acc.videoSec === 0) parts.push(`${fmtDur(acc.audioSec)} aud`);
  if (acc.codingSec > 0) parts.push(`${fmtDur(acc.codingSec)} code`);
  if (acc.codingXp > 0) parts.push(`${fmtCompact(acc.codingXp)} XP`);
  if (acc.credits > 0 && parts.length === 0) parts.push(`${fmtCompact(acc.credits)} cr`);
  if (!parts.length) return acc.importedOnly && acc.records > 0 && acc.ops === 0 ? "imported" : `${fmtCompact(acc.ops)} ops`;
  return parts.slice(0, 2).join(" · ");
}

function computeStreaks(activeDayKeys: readonly string[], anchorDay: string): { current: number; longest: number } {
  if (!activeDayKeys.length) return { current: 0, longest: 0 };
  const sorted = [...new Set(activeDayKeys)].sort();
  let longest = 1;
  let run = 1;
  for (let i = 1; i < sorted.length; i++) {
    const prev = Date.parse(`${sorted[i - 1]}T00:00:00Z`);
    const cur = Date.parse(`${sorted[i]}T00:00:00Z`);
    if (Math.round((cur - prev) / 86_400_000) === 1) {
      run++;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }

  // Current streak counts backward from the most recent active day (if within 1 day of anchor) or anchor itself.
  const activeSet = new Set(sorted);
  const anchorMs = Date.parse(`${anchorDay}T00:00:00Z`);
  let cursorMs = activeSet.has(anchorDay)
    ? anchorMs
    : activeSet.has(new Date(anchorMs - 86_400_000).toISOString().slice(0, 10))
      ? anchorMs - 86_400_000
      : -1;
  let current = 0;
  while (cursorMs > 0) {
    const key = new Date(cursorMs).toISOString().slice(0, 10);
    if (!activeSet.has(key)) break;
    current++;
    cursorMs -= 86_400_000;
  }
  return { current, longest };
}

function buildTrailingSeries(dailyMap: ReadonlyMap<string, number>, endDateIso: string, days: number): number[] {
  const endMs = Date.parse(`${endDateIso.slice(0, 10)}T00:00:00Z`);
  const out: number[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(endMs - i * 86_400_000).toISOString().slice(0, 10);
    out.push(dailyMap.get(day) ?? 0);
  }
  return out;
}

export function computeDashboardAnalytics(
  rawRecords: readonly NormalizedRecord[],
  opts: ComputeAnalyticsOptions = {},
): DashboardAnalytics {
  const generatedAt = opts.nowIso ?? new Date().toISOString();
  const sortMode = opts.sort ?? "cost";
  const providerFilterSet = opts.providerFilter?.length
    ? new Set(opts.providerFilter.map((p) => canonicalProviderId(p)))
    : undefined;

  const filtered = rawRecords.filter((r) => {
    const pid = canonicalProviderId(r.provider);
    if (providerFilterSet && !providerFilterSet.has(pid)) return false;
    if (opts.categoryFilter && classifyDashboardCategory(pid, r.category) !== opts.categoryFilter) return false;
    return true;
  });

  type UnitBucket = {
    ops: number;
    records: number;
    tokens: number;
    cacheReadTokens: number;
    images: number;
    videoSec: number;
    audioSec: number;
    audioChars: number;
    tracks: number;
    meshes: number;
    credits: number;
    codingSec: number;
    codingXp: number;
    importedOnly: boolean;
    usd: number;
    hasUsd: boolean;
    exactCount: number;
    estCount: number;
    unpricedCount: number;
    lastActive?: string;
    providers: Set<string>;
  };

  const emptyBucket = (): UnitBucket => ({
    ops: 0,
    records: 0,
    tokens: 0,
    cacheReadTokens: 0,
    images: 0,
    videoSec: 0,
    audioSec: 0,
    audioChars: 0,
    tracks: 0,
    meshes: 0,
    credits: 0,
    codingSec: 0,
    codingXp: 0,
    importedOnly: true,
    usd: 0,
    hasUsd: false,
    exactCount: 0,
    estCount: 0,
    unpricedCount: 0,
    providers: new Set<string>(),
  });

  const catBuckets = new Map<DashboardCategory, UnitBucket>(
    DASHBOARD_CATEGORIES.map((c) => [c, emptyBucket()]),
  );
  const provBuckets = new Map<string, UnitBucket & { category: DashboardCategory }>();
  const modelBuckets = new Map<string, {
    model: string;
    providerId: string;
    category: DashboardCategory;
    ops: number;
    records: number;
    tokens: number;
    rawVolume: number;
    rawUnit: string;
    usd: number;
    hasUsd: boolean;
    lastActive?: string;
  }>();

  const dailyOps = new Map<string, number>();
  const dailyUsd = new Map<string, number>();

  let totalOps = 0;
  let totalExactUsd = 0;
  let totalEstUsd = 0;
  let totalUnpriced = 0;
  let tokensTotal = 0;
  let tokensInput = 0;
  let tokensOutput = 0;
  let tokensCacheRead = 0;
  let tokensCacheCreate = 0;
  let cacheSavingsUsd = 0;
  let mediaImages = 0;
  let mediaVideoSec = 0;
  let audioChars = 0;
  let audioSec = 0;
  let musicTracks = 0;
  let meshes3d = 0;
  let totalCredits = 0;
  let minTsMs = Infinity;
  let maxTsMs = -Infinity;

  for (const r of filtered) {
    const pid = canonicalProviderId(r.provider);
    const dashCat = classifyDashboardCategory(pid, r.category);
    const ops = opCount(r);
    const tsMs = Date.parse(r.ts);
    if (Number.isFinite(tsMs)) {
      if (tsMs < minTsMs) minTsMs = tsMs;
      if (tsMs > maxTsMs) maxTsMs = tsMs;
    }

    const cost = estimateByokCost({
      providerId: pid,
      quantity: r.quantity,
      rawAmount: r.rawAmount,
      rawUnit: r.rawUnit,
      explicitUsd: r.usdEst,
      source: r.source,
    });

    totalOps += ops;
    if (cost.usd != null) {
      if (cost.basis === "ledger-exact") totalExactUsd += cost.usd;
      else totalEstUsd += cost.usd;
    } else {
      totalUnpriced += 1;
    }

    const tok = r.rawUnit === "tokens" || r.unit === "token"
      ? r.rawAmount
      : (r.tokenUsage ? r.tokenUsage.input + r.tokenUsage.output + r.tokenUsage.cacheRead + r.tokenUsage.cacheCreate : 0);
    const img = (r.unit === "image" || r.rawUnit === "images" || r.outputUnit === "image")
      ? (r.outputQuantity ?? r.quantity ?? r.rawAmount) : 0;
    const vidSec = r.category === "video" && (r.durationSeconds || r.unit === "second")
      ? (r.durationSeconds ?? r.rawAmount) : 0;
    const audSec = (r.category === "audio" || r.category === "music") && (r.durationSeconds || r.unit === "second")
      ? (r.durationSeconds ?? r.rawAmount) : 0;
    const chars = r.unit === "character" || r.rawUnit === "characters" ? r.rawAmount : 0;
    const trk = r.outputUnit === "track" || r.rawUnit === "tracks" || (r.category === "music" && r.unit === "clip")
      ? (r.outputQuantity ?? r.quantity ?? r.rawAmount) : 0;
    const mesh = r.category === "3d" || r.rawUnit === "meshes" ? (r.outputQuantity ?? r.quantity ?? 1) : 0;
    const cred = r.rawUnit === "credits" || (r.unit === "credit" && r.rawUnit !== "usd" && r.rawUnit !== "xp") ? r.rawAmount : 0;
    const codingSec = r.category === "coding" && r.rawUnit === "seconds" ? r.rawAmount : 0;
    const codingXp = r.rawUnit === "xp" ? r.rawAmount : 0;
    const isImportedRow = isImportRecord({ provider: pid })
      || isExternalImportProvider(pid)
      || r.operation === "import"
      || r.operation === "import-external";

    tokensTotal += tok;
    if (r.tokenUsage) {
      tokensInput += r.tokenUsage.input;
      tokensOutput += r.tokenUsage.output;
      tokensCacheRead += r.tokenUsage.cacheRead;
      tokensCacheCreate += r.tokenUsage.cacheCreate;
    }
    cacheSavingsUsd += computeCacheSavingsUsd(r);
    mediaImages += img;
    mediaVideoSec += vidSec;
    audioChars += chars;
    audioSec += audSec;
    musicTracks += trk;
    meshes3d += mesh;
    totalCredits += cred;

    const applyToBucket = (b: UnitBucket) => {
      b.ops += ops;
      b.records += 1;
      b.tokens += tok;
      b.cacheReadTokens += r.tokenUsage?.cacheRead ?? 0;
      b.images += img;
      b.videoSec += vidSec;
      b.audioSec += audSec;
      b.audioChars += chars;
      b.tracks += trk;
      b.meshes += mesh;
      b.credits += cred;
      b.codingSec += codingSec;
      b.codingXp += codingXp;
      if (!isImportedRow) b.importedOnly = false;
      b.providers.add(pid);
      if (cost.usd != null) {
        b.usd += cost.usd;
        b.hasUsd = true;
        if (cost.basis === "ledger-exact") b.exactCount++;
        else b.estCount++;
      } else {
        b.unpricedCount++;
      }
      if (!b.lastActive || r.ts > b.lastActive) b.lastActive = r.ts;
    };

    const catB = catBuckets.get(dashCat)!;
    applyToBucket(catB);

    let provB = provBuckets.get(pid);
    if (!provB) {
      provB = { ...emptyBucket(), category: dashCat };
      provBuckets.set(pid, provB);
    }
    applyToBucket(provB);

    if (r.model && r.model.trim()) {
      const mKey = `${pid}::${r.model.trim()}`;
      let mb = modelBuckets.get(mKey);
      if (!mb) {
        mb = {
          model: r.model.trim(),
          providerId: pid,
          category: dashCat,
          ops: 0,
          records: 0,
          tokens: 0,
          rawVolume: 0,
          rawUnit: r.rawUnit,
          usd: 0,
          hasUsd: false,
        };
        modelBuckets.set(mKey, mb);
      }
      mb.ops += ops;
      mb.records += 1;
      mb.tokens += tok;
      mb.rawVolume += r.rawAmount;
      if (cost.usd != null) {
        mb.usd += cost.usd;
        mb.hasUsd = true;
      }
      if (!mb.lastActive || r.ts > mb.lastActive) mb.lastActive = r.ts;
    }

    const dayKey = r.ts.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
      dailyOps.set(dayKey, (dailyOps.get(dayKey) ?? 0) + ops);
      dailyUsd.set(dayKey, (dailyUsd.get(dayKey) ?? 0) + (cost.usd ?? 0));
    }
  }

  const totalSpendUsd = Number((totalExactUsd + totalEstUsd).toFixed(2));
  const useSpendForShare = totalSpendUsd > 0;
  const shareDenominator = useSpendForShare ? totalSpendUsd : Math.max(1, totalOps);

  const categories: CategorySummary[] = DASHBOARD_CATEGORIES.map((cat) => {
    const meta = CATEGORY_META[cat];
    const b = catBuckets.get(cat)!;
    const num = useSpendForShare ? b.usd : b.ops;
    return {
      category: cat,
      label: meta.label,
      shortLabel: meta.shortLabel,
      glyph: meta.glyph,
      fillChar: meta.fillChar,
      ops: Number(b.ops.toFixed(2)),
      records: b.records,
      providers: b.providers.size,
      usd: Number(b.usd.toFixed(2)),
      pricedRecords: b.exactCount + b.estCount,
      unpricedRecords: b.unpricedCount,
      sharePct: shareDenominator > 0 ? Number(((num / shareDenominator) * 100).toFixed(1)) : 0,
      tokens: b.tokens,
      images: Number(b.images.toFixed(1)),
      videoSec: Number(b.videoSec.toFixed(1)),
      audioSec: Number(b.audioSec.toFixed(1)),
      audioChars: b.audioChars,
      tracks: Number(b.tracks.toFixed(1)),
      meshes: Number(b.meshes.toFixed(1)),
      credits: Number(b.credits.toFixed(2)),
      primaryUnitSummary: summarizeUnits(b),
    };
  }).sort((a, b) => (b.usd - a.usd) || (b.ops - a.ops));

  const providers: ProviderRow[] = [...provBuckets.entries()].map(([pid, b]) => {
    const isByok = BYOK_PROVIDER_MAP.has(pid);
    const isCli = LOCAL_CLI_MAP.has(pid);
    const isImported = isImportRecord({ provider: pid }) || isExternalImportProvider(pid);
    const binding = opts.keyBindings?.get(pid);
    const keyStatus = isImported
      ? "imported"
      : isCli
        ? "local-cli"
        : binding?.configured
          ? (binding.source === "env" ? "env" : binding.source === "c0vibe" ? "c0vibe" : "vt-cfg")
          : isByok ? "ledger" : "local";
    const basis: PricingBasis = !b.hasUsd
      ? "unpriced"
      : b.exactCount > 0 && b.estCount === 0 ? "ledger-exact" : "est";
    const num = useSpendForShare ? b.usd : b.ops;
    return {
      providerId: pid,
      name: displayProviderName(pid),
      category: b.category,
      isByok,
      isCli,
      keyStatus,
      ops: Number(b.ops.toFixed(2)),
      records: b.records,
      tokens: b.tokens,
      cacheReadTokens: b.cacheReadTokens,
      images: Number(b.images.toFixed(1)),
      videoSec: Number(b.videoSec.toFixed(1)),
      audioSec: Number(b.audioSec.toFixed(1)),
      audioChars: b.audioChars,
      tracks: Number(b.tracks.toFixed(1)),
      meshes: Number(b.meshes.toFixed(1)),
      credits: Number(b.credits.toFixed(2)),
      primaryUnitSummary: summarizeUnits(b),
      ...(b.hasUsd ? { usd: Number(b.usd.toFixed(2)) } : {}),
      pricingBasis: basis,
      sharePct: shareDenominator > 0 ? Number(((num / shareDenominator) * 100).toFixed(1)) : 0,
      ...(b.lastActive ? { lastActive: b.lastActive } : {}),
    };
  });

  const sortRows = <T extends { usd?: number; ops: number; lastActive?: string; tokens?: number }>(rows: T[]): T[] =>
    rows.sort((a, b) => {
      if (sortMode === "recent") {
        return (b.lastActive ?? "").localeCompare(a.lastActive ?? "") || ((b.usd ?? 0) - (a.usd ?? 0));
      }
      if (sortMode === "usage") {
        return ((b.tokens ?? 0) - (a.tokens ?? 0)) || (b.ops - a.ops) || ((b.usd ?? 0) - (a.usd ?? 0));
      }
      return ((b.usd ?? -1) - (a.usd ?? -1)) || (b.ops - a.ops);
    });

  sortRows(providers);

  const models: ModelRow[] = [...modelBuckets.values()].map((mb) => {
    const num = useSpendForShare ? mb.usd : mb.ops;
    return {
      model: mb.model,
      providerId: mb.providerId,
      category: mb.category,
      ops: Number(mb.ops.toFixed(2)),
      records: mb.records,
      tokens: mb.tokens,
      rawVolume: Number(mb.rawVolume.toFixed(2)),
      rawUnit: mb.rawUnit,
      ...(mb.hasUsd ? { usd: Number(mb.usd.toFixed(2)) } : {}),
      sharePct: shareDenominator > 0 ? Number(((num / shareDenominator) * 100).toFixed(1)) : 0,
      ...(mb.lastActive ? { lastActive: mb.lastActive } : {}),
    };
  });
  sortRows(models);

  // Anchor sparklines/heatmap to the latest observed record date or today, whichever is newer within reason.
  const todayIso = generatedAt.slice(0, 10);
  const latestDataIso = Number.isFinite(maxTsMs) ? new Date(maxTsMs).toISOString().slice(0, 10) : todayIso;
  const endDateIso = latestDataIso > todayIso ? latestDataIso : todayIso;
  const sparkAnchor = Number.isFinite(maxTsMs) && (Date.parse(`${todayIso}T00:00:00Z`) - maxTsMs) > 35 * 86_400_000
    ? latestDataIso
    : endDateIso;

  const last7dUsdSeries = buildTrailingSeries(dailyUsd, sparkAnchor, 7);
  const last30dUsdSeries = buildTrailingSeries(dailyUsd, sparkAnchor, 30);
  const last7dOpsSeries = buildTrailingSeries(dailyOps, sparkAnchor, 7);
  const last30dOpsSeries = buildTrailingSeries(dailyOps, sparkAnchor, 30);

  const last7dUsd = Number(last7dUsdSeries.reduce((s, v) => s + v, 0).toFixed(2));
  const last30dUsd = Number(last30dUsdSeries.reduce((s, v) => s + v, 0).toFixed(2));
  const last7dSeries = last7dUsd > 0 ? last7dUsdSeries : last7dOpsSeries;
  const last30dSeries = last30dUsd > 0 ? last30dUsdSeries : last30dOpsSeries;

  // Burn rate uses 30d window when populated, falling back to 7d or observed active span.
  let burnBasisDays = 30;
  let burnRateDailyUsd = 0;
  if (last30dUsd > 0) {
    burnBasisDays = 30;
    burnRateDailyUsd = last30dUsd / 30;
  } else if (last7dUsd > 0) {
    burnBasisDays = 7;
    burnRateDailyUsd = last7dUsd / 7;
  } else if (totalSpendUsd > 0 && Number.isFinite(minTsMs) && Number.isFinite(maxTsMs)) {
    burnBasisDays = Math.max(1, Math.min(30, Math.ceil((maxTsMs - minTsMs) / 86_400_000) + 1));
    burnRateDailyUsd = totalSpendUsd / burnBasisDays;
  }

  const streaks = computeStreaks([...dailyOps.keys()], sparkAnchor);
  const activeByokProviders = providers.filter((p) => p.isByok).length;
  const activeCliProviders = providers.filter((p) => p.isCli).length;
  const activeOtherProviders = providers.filter((p) => !p.isByok && !p.isCli).length;

  return {
    generatedAt,
    range: Number.isFinite(minTsMs)
      ? { from: new Date(minTsMs).toISOString(), to: new Date(maxTsMs).toISOString() }
      : {},
    totals: {
      records: filtered.length,
      ops: Number(totalOps.toFixed(2)),
      spendUsd: totalSpendUsd,
      exactUsd: Number(totalExactUsd.toFixed(2)),
      estimatedUsd: Number(totalEstUsd.toFixed(2)),
      unpricedRecords: totalUnpriced,
      tokensTotal,
      tokensInput,
      tokensOutput,
      tokensCacheRead,
      tokensCacheCreate,
      cacheSavingsUsd: Number(cacheSavingsUsd.toFixed(2)),
      mediaImages: Number(mediaImages.toFixed(1)),
      mediaVideoSec: Number(mediaVideoSec.toFixed(1)),
      audioChars,
      audioSec: Number(audioSec.toFixed(1)),
      musicTracks: Number(musicTracks.toFixed(1)),
      meshes3d: Number(meshes3d.toFixed(1)),
      credits: Number(totalCredits.toFixed(2)),
      activeByokProviders,
      totalByokProviders: BYOK_PROVIDERS.length,
      activeCliProviders,
      activeOtherProviders,
      burnRateDailyUsd: Number(burnRateDailyUsd.toFixed(2)),
      projected30dUsd: Number((burnRateDailyUsd * 30).toFixed(2)),
      burnBasisDays,
      currentStreakDays: streaks.current,
      longestStreakDays: streaks.longest,
    },
    categories,
    providers,
    models,
    dailyOps,
    dailyUsd,
    last7dSeries,
    last30dSeries,
    last7dUsd,
    last30dUsd,
    endDateIso: sparkAnchor,
  };
}
