// Flagship Executive Usage Dashboard renderer (`vibetrack` / `vibetrack stats` / `vibetrack watch`).
// Responsive from 80 cols to 144+ cols, ANSI-clean, monochrome-safe (--no-color / NO_COLOR),
// with KPI strip, 5-category stacked breakdown, 7d/30d sparklines + GitHub-style calendar heatmap,
// sortable Provider Matrix, and Top Models Leaderboard.

import {
  boxBottom,
  boxDivider,
  boxRow,
  boxSplitRow,
  boxTop,
  createTheme,
  csvCell,
  fmtCompact,
  fmtPct,
  fmtUsd,
  padLeftVisible,
  padRightVisible,
  resolveTerminalWidth,
  truncateVisible,
  type Theme,
  type ThemeOptions,
} from "./ansi.ts";
import { renderCalendarHeatmap, renderMeter, renderSparkline, renderStackedBar } from "./charts.ts";
import type { DashboardAnalytics, SortMode } from "./metrics.ts";

export interface RenderDashboardOptions extends ThemeOptions {
  readonly width?: number;
  readonly sort?: SortMode;
  readonly sinceLabel?: string;
  readonly filterLabel?: string;
  readonly watchMeta?: { readonly frame: number; readonly intervalSeconds: number };
  readonly maxProviders?: number;
  readonly maxModels?: number;
}

function fmtDurShort(seconds: number): string {
  const s = Math.round(seconds);
  if (s >= 3600) return `${fmtCompact(Math.round(s / 3600))}h`;
  if (s >= 120) return `${Math.round(s / 60)}m`;
  return `${s}s`;
}

function mediaUnitsLine(t: DashboardAnalytics["totals"]): string {
  const parts: string[] = [];
  if (t.mediaImages > 0) parts.push(`${fmtCompact(t.mediaImages)} img`);
  if (t.mediaVideoSec > 0) parts.push(`${fmtDurShort(t.mediaVideoSec)} vid`);
  if (t.musicTracks > 0) parts.push(`${fmtCompact(t.musicTracks)} trk`);
  if (t.audioSec > 0) parts.push(`${fmtDurShort(t.audioSec)} aud`);
  if (t.audioChars > 0) parts.push(`${fmtCompact(t.audioChars)} chr`);
  if (t.meshes3d > 0) parts.push(`${fmtCompact(t.meshes3d)} 3D`);
  if (t.credits > 0 && parts.length < 3) parts.push(`${fmtCompact(t.credits)} cr`);
  return parts.length ? parts.slice(0, 3).join(" · ") : "0 media units";
}

function renderKpiStrip(a: DashboardAnalytics, width: number, theme: Theme): string[] {
  const t = a.totals;
  const inner = width - 4;
  const spendTag = t.unpricedRecords > 0 && t.spendUsd === 0
    ? "unpriced"
    : t.exactUsd > 0 && t.estimatedUsd === 0 ? "exact" : "est+exact";

  const cards = [
    {
      label: `TOTAL SPEND (${spendTag})`,
      value: t.spendUsd > 0 ? theme.bold(theme.amber(fmtUsd(t.spendUsd))) : theme.muted("$0.00"),
      sub: `${fmtCompact(t.ops)} ops · ${fmtCompact(t.records)} recs`,
    },
    {
      label: `BURN (${t.burnBasisDays}D) / 30D PROJ`,
      value: `${theme.bold(theme.cyan(`${fmtUsd(t.burnRateDailyUsd)}/d`))} ${theme.muted("→")} ${theme.bold(theme.amber(fmtUsd(t.projected30dUsd)))}`,
      sub: `7d ${fmtUsd(a.last7dUsd)} · 30d ${fmtUsd(a.last30dUsd)}`,
    },
    {
      label: "TOKENS & CACHE SAVED",
      value: `${theme.bold(theme.sky(fmtCompact(t.tokensTotal)))} ${theme.muted("tok")}`,
      sub: t.cacheSavingsUsd > 0
        ? `${theme.emerald(`+${t.cacheSavingsUsd >= 10_000 ? `$${fmtCompact(t.cacheSavingsUsd)}` : fmtUsd(t.cacheSavingsUsd)} saved`)} (${fmtCompact(t.tokensCacheRead)})`
        : mediaUnitsLine(t),
    },
    {
      label: "ACTIVE STACK & STREAK",
      value: `${theme.bold(theme.emerald(`${t.activeByokProviders}/${t.totalByokProviders}`))} ${theme.muted("BYOK")} · ${theme.bold(theme.sky(`${t.activeCliProviders}`))} ${theme.muted("CLIs")}`,
      sub: `streak ${t.currentStreakDays}d (best ${t.longestStreakDays}d)`,
    },
  ];

  // Wide >= 112 cols: 4 cards across; narrow < 112 cols: clean 2x2 grid.
  if (width >= 112) {
    const sep = ` ${theme.border("│")} `;
    const colW = Math.floor((inner - 9) / 4);
    const row1 = cards.map((c) => padRightVisible(theme.muted(c.label), colW)).join(sep);
    const row2 = cards.map((c) => padRightVisible(c.value, colW)).join(sep);
    const row3 = cards.map((c) => padRightVisible(theme.slate(c.sub), colW)).join(sep);
    return [boxRow(row1, width, theme), boxRow(row2, width, theme), boxRow(row3, width, theme)];
  }

  const sep = ` ${theme.border("│")} `;
  const colW = Math.floor((inner - 3) / 2);
  const pair = (left: (typeof cards)[number], right: (typeof cards)[number]): string[] => [
    boxRow(`${padRightVisible(theme.muted(left.label), colW)}${sep}${padRightVisible(theme.muted(right.label), colW)}`, width, theme),
    boxRow(`${padRightVisible(left.value, colW)}${sep}${padRightVisible(right.value, colW)}`, width, theme),
    boxRow(`${padRightVisible(theme.slate(left.sub), colW)}${sep}${padRightVisible(theme.slate(right.sub), colW)}`, width, theme),
  ];
  return [
    ...pair(cards[0], cards[1]),
    boxRow(theme.border("─".repeat(inner)), width, theme),
    ...pair(cards[2], cards[3]),
  ];
}

function renderCategoryPanel(a: DashboardAnalytics, width: number, theme: Theme): string[] {
  const inner = width - 4;
  const useSpend = a.totals.spendUsd > 0;
  const barWidth = Math.max(24, inner);
  const segments = a.categories.map((c) => ({
    value: useSpend ? c.usd : c.ops,
    fillChar: c.fillChar,
    color: theme.categoryColor(c.category),
  }));

  const lines: string[] = [
    boxDivider("CATEGORY BREAKDOWN · 37 BYOK + LOCAL CLIs", width, theme),
    boxRow(renderStackedBar(segments, barWidth, theme), width, theme),
  ];

  const compact = width < 96;
  const labelW = compact ? 17 : 27;
  const meterW = compact ? 10 : Math.min(18, Math.max(12, Math.floor(inner * 0.16)));
  const shareW = 6;
  const spendW = 11;
  const provW = compact ? 4 : 6;
  const unitW = Math.max(10, inner - labelW - meterW - shareW - spendW - provW - 5);

  const header = [
    padRightVisible(theme.muted("CATEGORY"), labelW),
    padRightVisible(theme.muted(compact ? "MIX" : "DISTRIBUTION"), meterW),
    padLeftVisible(theme.muted("SHARE"), shareW),
    padLeftVisible(theme.muted("SPEND"), spendW),
    padLeftVisible(theme.muted("PRV"), provW),
    padRightVisible(theme.muted("PRIMARY UNITS"), unitW),
  ].join(" ");
  lines.push(boxRow(header, width, theme));

  for (const cat of a.categories) {
    const color = theme.categoryColor(cat.category);
    const label = `${color(cat.glyph)} ${compact ? cat.shortLabel : cat.label}`;
    const meter = renderMeter(cat.sharePct / 100, meterW, color, theme);
    const spendText = cat.usd > 0
      ? theme.amber(fmtUsd(cat.usd))
      : cat.records > 0 ? theme.muted("unpriced") : theme.muted("—");
    const row = [
      padRightVisible(label, labelW),
      meter,
      padLeftVisible(cat.sharePct > 0 ? theme.fg(fmtPct(cat.sharePct)) : theme.muted("0.0%"), shareW),
      padLeftVisible(spendText, spendW),
      padLeftVisible(cat.providers > 0 ? theme.slate(String(cat.providers)) : theme.muted("0"), provW),
      padRightVisible(cat.records > 0 ? theme.slate(cat.primaryUnitSummary) : theme.muted("idle"), unitW),
    ].join(" ");
    lines.push(boxRow(row, width, theme));
  }

  return lines;
}

function renderActivityPanel(a: DashboardAnalytics, width: number, theme: Theme): string[] {
  const inner = width - 4;
  const spark7 = renderSparkline(a.last7dSeries, theme);
  const spark30 = renderSparkline(a.last30dSeries, theme);
  const heatValues = a.totals.spendUsd > 0 ? a.dailyUsd : a.dailyOps;

  const lines: string[] = [
    boxDivider(`ACTIVITY RHYTHM · ENDING ${a.endDateIso}`, width, theme),
  ];

  // Wide >= 116 cols: sparklines & media summary on left, calendar heatmap on right!
  if (width >= 116) {
    const leftW = 46;
    const rightW = inner - leftW - 3;
    const heat = renderCalendarHeatmap(heatValues, { endDateIso: a.endDateIso, maxWidth: rightW, theme });
    const leftCol = [
      `${theme.muted("7D SPARK     ")} ${spark7}`,
      `${theme.muted("7D TOTAL     ")} ${theme.bold(theme.cyan(fmtUsd(a.last7dUsd)))}`,
      "",
      `${theme.muted("30D SPARK    ")} ${spark30}`,
      `${theme.muted("30D TOTAL    ")} ${theme.bold(theme.amber(fmtUsd(a.last30dUsd)))}`,
      "",
      `${theme.muted("PEAK DAY     ")} ${heat.peakDay ? `${theme.emerald(heat.peakDay.day)} (${a.totals.spendUsd > 0 ? fmtUsd(heat.peakDay.value) : `${fmtCompact(heat.peakDay.value)} ops`})` : theme.muted("none yet")}`,
      `${theme.muted("MEDIA UNITS  ")} ${theme.slate(mediaUnitsLine(a.totals))}`,
      `${theme.muted("STREAK       ")} ${theme.emerald(`${a.totals.currentStreakDays}d current`)} · ${theme.slate(`${a.totals.longestStreakDays}d longest`)}`,
    ];
    const rowCount = Math.max(leftCol.length, heat.lines.length);
    for (let i = 0; i < rowCount; i++) {
      const l = padRightVisible(leftCol[i] ?? "", leftW);
      const r = padRightVisible(heat.lines[i] ?? "", rightW);
      lines.push(boxRow(`${l} ${theme.border("│")} ${r}`, width, theme));
    }
    return lines;
  }

  // Compact / 80-col stacked layout: sparklines line + full-width adaptive calendar heatmap.
  lines.push(boxRow(
    `${theme.muted("7D")} ${spark7} ${theme.cyan(fmtUsd(a.last7dUsd))}   ${theme.muted("30D")} ${spark30} ${theme.amber(fmtUsd(a.last30dUsd))}`,
    width,
    theme,
  ));
  const heat = renderCalendarHeatmap(heatValues, { endDateIso: a.endDateIso, maxWidth: inner, theme });
  for (const hLine of heat.lines) {
    lines.push(boxRow(hLine, width, theme));
  }
  return lines;
}

function renderProviderMatrix(
  a: DashboardAnalytics,
  width: number,
  theme: Theme,
  sort: SortMode,
  maxRows: number,
): string[] {
  const inner = width - 4;
  const lines: string[] = [
    boxDivider(`PROVIDER MATRIX · SORT:${sort.toUpperCase()} (${a.providers.length} ACTIVE)`, width, theme),
  ];

  if (!a.providers.length) {
    lines.push(boxRow(theme.muted("No active providers in this filter window. Run `vibetrack byok` or `vibetrack doctor`."), width, theme));
    return lines;
  }

  const narrow = width < 96;
  const nameW = narrow ? 15 : 18;
  const catW = narrow ? 7 : 10;
  const srcW = narrow ? 7 : 9;
  const opsW = 7;
  const spendW = 11;
  const basisW = narrow ? 0 : 7;
  const lastW = narrow ? 0 : 10;
  const fixedCols = nameW + catW + srcW + opsW + spendW + basisW + lastW + (narrow ? 5 : 7);
  const unitW = Math.max(10, inner - fixedCols);

  const headParts = [
    padRightVisible(theme.muted("PROVIDER"), nameW),
    padRightVisible(theme.muted("CAT"), catW),
    padRightVisible(theme.muted("SOURCE"), srcW),
    padLeftVisible(theme.muted("OPS"), opsW),
    padRightVisible(theme.muted("UNITS"), unitW),
    padLeftVisible(theme.muted("SPEND"), spendW),
  ];
  if (!narrow) {
    headParts.push(padRightVisible(theme.muted("BASIS"), basisW));
    headParts.push(padLeftVisible(theme.muted("RECENT"), lastW));
  }
  lines.push(boxRow(headParts.join(" "), width, theme));

  for (const row of a.providers.slice(0, maxRows)) {
    const color = theme.categoryColor(row.category);
    const catLabel = narrow ? row.category.toUpperCase() : row.category.toUpperCase();
    const srcBadge = row.keyStatus === "env"
      ? theme.emerald("env")
      : row.keyStatus === "c0vibe"
        ? theme.cyan("c0vibe")
        : row.keyStatus === "local-cli"
          ? theme.sky("cli")
          : theme.slate(row.keyStatus);
    const spendCell = row.usd != null
      ? theme.amber(fmtUsd(row.usd))
      : theme.muted("unpriced");
    const basisCell = row.pricingBasis === "ledger-exact"
      ? theme.emerald("exact")
      : row.pricingBasis === "est"
        ? theme.slate("est.")
        : theme.muted("unprcd");
    const parts = [
      padRightVisible(`${color("●")} ${theme.fg(row.providerId)}`, nameW),
      padRightVisible(color(catLabel), catW),
      padRightVisible(srcBadge, srcW),
      padLeftVisible(theme.fg(fmtCompact(row.ops)), opsW),
      padRightVisible(theme.slate(row.primaryUnitSummary), unitW),
      padLeftVisible(spendCell, spendW),
    ];
    if (!narrow) {
      parts.push(padRightVisible(basisCell, basisW));
      parts.push(padLeftVisible(theme.muted(row.lastActive ? row.lastActive.slice(0, 10) : "—"), lastW));
    }
    lines.push(boxRow(parts.join(" "), width, theme));
  }

  if (a.providers.length > maxRows) {
    lines.push(boxRow(theme.muted(`… +${a.providers.length - maxRows} more provider(s) · filter with --category or --provider`), width, theme));
  }

  return lines;
}

function renderTopModels(a: DashboardAnalytics, width: number, theme: Theme, maxRows: number): string[] {
  const inner = width - 4;
  const lines: string[] = [
    boxDivider(`TOP MODELS LEADERBOARD (${a.models.length} TRACKED)`, width, theme),
  ];

  if (!a.models.length) {
    lines.push(boxRow(theme.muted("No model-tagged records yet."), width, theme));
    return lines;
  }

  const narrow = width < 96;
  const rankW = 3;
  const provW = narrow ? 11 : 13;
  const opsW = 7;
  const spendW = 11;
  const barW = narrow ? 8 : 14;
  const modelW = Math.max(16, inner - rankW - provW - opsW - spendW - barW - 5);

  const header = [
    padRightVisible(theme.muted("#"), rankW),
    padRightVisible(theme.muted("MODEL"), modelW),
    padRightVisible(theme.muted("PROVIDER"), provW),
    padLeftVisible(theme.muted("OPS"), opsW),
    padLeftVisible(theme.muted("SPEND"), spendW),
    padRightVisible(theme.muted("SHARE"), barW),
  ].join(" ");
  lines.push(boxRow(header, width, theme));

  const maxShare = Math.max(...a.models.slice(0, maxRows).map((m) => m.sharePct), 1);
  for (const [index, m] of a.models.slice(0, maxRows).entries()) {
    const color = theme.categoryColor(m.category);
    const bar = renderMeter(m.sharePct / maxShare, barW, color, theme);
    const row = [
      padRightVisible(theme.muted(String(index + 1).padStart(2, "0")), rankW),
      padRightVisible(theme.fg(truncateVisible(m.model, modelW)), modelW),
      padRightVisible(color(m.providerId), provW),
      padLeftVisible(theme.slate(fmtCompact(m.ops)), opsW),
      padLeftVisible(m.usd != null ? theme.amber(fmtUsd(m.usd)) : theme.muted("unpriced"), spendW),
      bar,
    ].join(" ");
    lines.push(boxRow(row, width, theme));
  }

  return lines;
}

export function renderDashboard(analytics: DashboardAnalytics, opts: RenderDashboardOptions = {}): string {
  const width = resolveTerminalWidth(opts.width);
  const theme = createTheme(opts);
  const sort = opts.sort ?? "cost";
  const maxProviders = opts.maxProviders ?? 12;
  const maxModels = opts.maxModels ?? 8;

  const rangeText = analytics.range.from
    ? `${analytics.range.from.slice(0, 10)} → ${analytics.range.to!.slice(0, 10)}`
    : "no usage records yet";
  const rightTag = opts.watchMeta
    ? `WATCH #${opts.watchMeta.frame} · ${opts.watchMeta.intervalSeconds}s`
    : (opts.sinceLabel ? `WINDOW ${opts.sinceLabel}` : rangeText);

  const lines: string[] = [
    boxTop("VIBE USAGE · UNIVERSAL BYOK + CLI TELEMETRY", rightTag, width, theme),
  ];

  if (opts.filterLabel) {
    lines.push(boxSplitRow(theme.slate(`filters: ${opts.filterLabel}`), theme.muted(rangeText), width, theme));
  }

  if (analytics.totals.records === 0) {
    lines.push(
      ...renderKpiStrip(analytics, width, theme),
      boxDivider("GETTING STARTED", width, theme),
      boxRow(`${theme.cyan("vibetrack byok")}      ${theme.slate("Inspect all 37 BYOK providers across Chat, Media, Audio & Utility")}`, width, theme),
      boxRow(`${theme.cyan("vibetrack doctor")}    ${theme.slate("Audit local coding CLIs, C0VIBE ledgers & masked BYOK key bindings")}`, width, theme),
      boxRow(`${theme.cyan("vibetrack live")}      ${theme.slate("Run opt-in read-only balance & quota probes for configured BYOK keys")}`, width, theme),
      boxRow(`${theme.cyan("vibetrack sync")}      ${theme.slate("Pull usage from connected adapters or try `vibetrack sync --demo`")}`, width, theme),
      boxBottom(width, theme),
    );
    return lines.join("\n");
  }

  lines.push(
    ...renderKpiStrip(analytics, width, theme),
    ...renderCategoryPanel(analytics, width, theme),
    ...renderActivityPanel(analytics, width, theme),
    ...renderProviderMatrix(analytics, width, theme, sort, maxProviders),
    ...renderTopModels(analytics, width, theme, maxModels),
    boxDivider("", width, theme),
    boxSplitRow(
      theme.muted("commands: vibetrack byok · vibetrack live · vibetrack doctor · vibetrack watch"),
      theme.muted("100% local-first"),
      width,
      theme,
    ),
    boxBottom(width, theme),
  );

  return lines.join("\n");
}

export function buildDashboardJson(analytics: DashboardAnalytics): Record<string, unknown> {
  return {
    schema: "vibetracker.universal-dashboard/2.0",
    generatedAt: analytics.generatedAt,
    range: analytics.range,
    totals: analytics.totals,
    categories: analytics.categories,
    providers: analytics.providers,
    models: analytics.models,
    activity: {
      endDate: analytics.endDateIso,
      last7dUsd: analytics.last7dUsd,
      last30dUsd: analytics.last30dUsd,
      last7dSeries: analytics.last7dSeries,
      last30dSeries: analytics.last30dSeries,
    },
  };
}

export function renderDashboardCsv(analytics: DashboardAnalytics): string {
  const header = [
    "provider",
    "name",
    "category",
    "is_byok",
    "key_status",
    "ops",
    "records",
    "tokens",
    "cache_read_tokens",
    "images",
    "video_sec",
    "audio_sec",
    "audio_chars",
    "tracks",
    "meshes",
    "credits",
    "usd",
    "pricing_basis",
    "share_pct",
    "last_active",
  ].join(",");

  const rows = analytics.providers.map((p) => [
    p.providerId,
    p.name,
    p.category,
    p.isByok,
    p.keyStatus,
    p.ops,
    p.records,
    p.tokens,
    p.cacheReadTokens,
    p.images,
    p.videoSec,
    p.audioSec,
    p.audioChars,
    p.tracks,
    p.meshes,
    p.credits,
    p.usd ?? "",
    p.pricingBasis,
    p.sharePct,
    p.lastActive ?? "",
  ].map(csvCell).join(","));

  return [header, ...rows].join("\n") + "\n";
}
