// Dedicated 37-Provider BYOK Matrix renderer (`vibetrack byok` / `vibetrack --byok`).
// Shows all 4 C0X categories, key detection source (masked), live balance API capability,
// recorded local usage, and exact/estimated/unpriced spend.

import type { ByokKeyBinding } from "../adapters/key-bindings.ts";
import {
  BYOK_CATEGORIES,
  BYOK_PROVIDERS,
  CATEGORY_META,
  type ByokCategory,
  type ByokProviderSpec,
} from "../registry/index.ts";
import {
  boxBottom,
  boxDivider,
  boxRow,
  boxSplitRow,
  boxTop,
  createTheme,
  csvCell,
  fmtCompact,
  fmtUsd,
  padLeftVisible,
  padRightVisible,
  resolveTerminalWidth,
  type Theme,
  type ThemeOptions,
} from "./ansi.ts";
import type { DashboardAnalytics, ProviderRow } from "./metrics.ts";

export interface ByokMatrixEntry {
  readonly spec: ByokProviderSpec;
  readonly binding: ByokKeyBinding;
  readonly usage?: ProviderRow;
}

export interface RenderByokOptions extends ThemeOptions {
  readonly width?: number;
  readonly categoryFilter?: ByokCategory;
  readonly providerFilter?: readonly string[];
  readonly configuredOnly?: boolean;
}

export function buildByokMatrixEntries(
  bindings: ReadonlyMap<string, ByokKeyBinding>,
  analytics: DashboardAnalytics,
  opts: Pick<RenderByokOptions, "categoryFilter" | "providerFilter" | "configuredOnly"> = {},
): ByokMatrixEntry[] {
  const usageById = new Map(analytics.providers.map((p) => [p.providerId, p]));
  const filterSet = opts.providerFilter?.length
    ? new Set(opts.providerFilter.map((s) => s.trim().toLowerCase()))
    : undefined;

  return BYOK_PROVIDERS.filter((spec) => {
    if (opts.categoryFilter && spec.category !== opts.categoryFilter) return false;
    if (filterSet && !filterSet.has(spec.id) && !spec.aliases.some((a) => filterSet.has(a))) return false;
    const binding = bindings.get(spec.id);
    if (opts.configuredOnly && !binding?.configured) return false;
    return true;
  }).map((spec) => ({
    spec,
    binding: bindings.get(spec.id) ?? {
      providerId: spec.id,
      configured: false,
      source: "not-set",
      maskedLabel: "not-set",
      hasAdminKey: false,
      hasSecondaryCredential: false,
      liveProbeReady: false,
      liveProbeReason: spec.liveProbe.note,
    },
    usage: usageById.get(spec.id),
  }));
}

function keyBadge(binding: ByokKeyBinding, theme: Theme, narrow: boolean): string {
  if (binding.source === "env") {
    return theme.emerald(narrow ? "● env" : `● env:${binding.matchedEnvVar ?? "SET"}`);
  }
  if (binding.source === "vibetracker") return theme.emerald("● vt-keyring");
  if (binding.source === "c0vibe") return theme.cyan("● c0vibe");
  if (binding.source === "c0vibe-ledger") return theme.amber("◐ ledger");
  return theme.muted("○ not-set");
}

function liveCapBadge(spec: ByokProviderSpec, theme: Theme, narrow: boolean): string {
  if (!spec.liveProbe.supported) return theme.muted(narrow ? "ledger" : "ledger-only");
  if (spec.liveProbe.requiresAdminKey) return theme.amber(narrow ? "GET*" : `GET ${spec.liveProbe.mode}*`);
  return theme.cyan(narrow ? `GET ${spec.liveProbe.mode.slice(0, 3)}` : `GET ${spec.liveProbe.mode}`);
}

function spendBadge(usage: ProviderRow | undefined, theme: Theme, narrow: boolean): string {
  if (!usage) return theme.muted("—");
  if (usage.usd == null) return theme.muted("unpriced");
  const tag = usage.pricingBasis === "ledger-exact" ? " exact" : " est.";
  return `${theme.amber(fmtUsd(usage.usd))}${narrow ? "" : theme.muted(tag)}`;
}

export function renderByokMatrix(
  bindings: ReadonlyMap<string, ByokKeyBinding>,
  analytics: DashboardAnalytics,
  opts: RenderByokOptions = {},
): string {
  const width = resolveTerminalWidth(opts.width);
  const theme = createTheme(opts);
  const inner = width - 4;
  const entries = buildByokMatrixEntries(bindings, analytics, opts);
  const narrow = width < 96;

  const totalConfigured = entries.filter((e) => e.binding.configured).length;
  const totalWithUsage = entries.filter((e) => Boolean(e.usage)).length;
  const totalLiveCapable = entries.filter((e) => e.spec.liveProbe.supported).length;
  const totalLiveReady = entries.filter((e) => e.binding.liveProbeReady).length;

  const lines: string[] = [
    boxTop("UNIVERSAL BYOK REGISTRY · ALL 37 C0X PROVIDERS", `${entries.length}/${BYOK_PROVIDERS.length} SHOWN`, width, theme),
    boxSplitRow(
      [
        `${theme.bold(theme.emerald(String(totalConfigured)))} ${theme.muted("configured")}`,
        `${theme.bold(theme.cyan(String(totalWithUsage)))} ${theme.muted("with local usage")}`,
        `${theme.bold(theme.sky(`${totalLiveReady}/${totalLiveCapable}`))} ${theme.muted("live-probe ready")}`,
      ].join(`  ${theme.border("·")}  `),
      theme.muted("keys masked · zero leaks"),
      width,
      theme,
    ),
  ];

  const idW = narrow ? 21 : 22;
  const keyW = narrow ? 11 : 25;
  const liveW = narrow ? 9 : 13;
  const spendW = narrow ? 10 : 14;
  const usageW = Math.max(10, inner - idW - keyW - liveW - spendW - 4);

  const categoriesToShow: readonly ByokCategory[] = opts.categoryFilter
    ? [opts.categoryFilter]
    : BYOK_CATEGORIES;

  const extraTag = (spec: ByokProviderSpec): string => {
    if (spec.id === "bfl") return " (FLUX)";
    if (spec.id === "sand-ai") return " (MAGI-2)";
    if (spec.id === "byteplus") return " (Ark)";
    if (spec.id === "xai") return " (Grok)";
    return "";
  };

  for (const cat of categoriesToShow) {
    const catEntries = entries.filter((e) => e.spec.category === cat);
    if (!catEntries.length) continue;
    const meta = CATEGORY_META[cat];
    const catColor = theme.categoryColor(cat);
    const catConf = catEntries.filter((e) => e.binding.configured).length;
    lines.push(boxDivider(`${meta.glyph} ${meta.label.toUpperCase()} (${catEntries.length} · ${catConf} SET)`, width, theme));

    const header = [
      padRightVisible(theme.muted("PROVIDER"), idW),
      padRightVisible(theme.muted("KEY BINDING"), keyW),
      padRightVisible(theme.muted("LIVE API"), liveW),
      padRightVisible(theme.muted("LOCAL USAGE"), usageW),
      padLeftVisible(theme.muted("SPEND"), spendW),
    ].join(" ");
    lines.push(boxRow(header, width, theme));

    for (const entry of catEntries) {
      const { spec, binding, usage } = entry;
      const tag = narrow ? "" : extraTag(spec);
      const nameCell = `${catColor("▸")} ${theme.fg(spec.id)}${tag ? theme.muted(tag) : ""}`;
      const usageCell = usage
        ? `${theme.fg(fmtCompact(usage.ops))} ${theme.muted("ops")} · ${theme.slate(usage.primaryUnitSummary)}`
        : theme.muted(`idle (${spec.unitKind})`);
      const row = [
        padRightVisible(nameCell, idW),
        padRightVisible(keyBadge(binding, theme, narrow), keyW),
        padRightVisible(liveCapBadge(spec, theme, narrow), liveW),
        padRightVisible(usageCell, usageW),
        padLeftVisible(spendBadge(usage, theme, narrow), spendW),
      ].join(" ");
      lines.push(boxRow(row, width, theme));
    }
  }

  lines.push(
    boxDivider("", width, theme),
    boxSplitRow(
      theme.muted("GET* = admin-scoped key needed · run `vibetrack live` for read-only balance probe"),
      theme.muted("37/37 mapped"),
      width,
      theme,
    ),
    boxBottom(width, theme),
  );

  return lines.join("\n");
}

export function buildByokJson(
  bindings: ReadonlyMap<string, ByokKeyBinding>,
  analytics: DashboardAnalytics,
  opts: Pick<RenderByokOptions, "categoryFilter" | "providerFilter" | "configuredOnly"> = {},
): Record<string, unknown> {
  const entries = buildByokMatrixEntries(bindings, analytics, opts);
  return {
    schema: "vibetracker.byok-registry/2.0",
    totalRegistryProviders: BYOK_PROVIDERS.length,
    shown: entries.length,
    summary: {
      configured: entries.filter((e) => e.binding.configured).length,
      withLocalUsage: entries.filter((e) => Boolean(e.usage)).length,
      liveApiSupported: entries.filter((e) => e.spec.liveProbe.supported).length,
      liveProbeReady: entries.filter((e) => e.binding.liveProbeReady).length,
    },
    providers: entries.map(({ spec, binding, usage }) => ({
      id: spec.id,
      name: spec.name,
      category: spec.category,
      unitKind: spec.unitKind,
      envVars: spec.envVars,
      keyStatus: binding.source,
      configured: binding.configured,
      maskedLabel: binding.maskedLabel,
      liveProbeSupported: spec.liveProbe.supported,
      liveProbeMode: spec.liveProbe.mode,
      liveProbeReady: binding.liveProbeReady,
      liveProbeNote: spec.liveProbe.note,
      usage: usage
        ? {
            ops: usage.ops,
            records: usage.records,
            primaryUnitSummary: usage.primaryUnitSummary,
            usd: usage.usd ?? null,
            pricingBasis: usage.pricingBasis,
            lastActive: usage.lastActive ?? null,
          }
        : null,
    })),
  };
}

export function renderByokCsv(
  bindings: ReadonlyMap<string, ByokKeyBinding>,
  analytics: DashboardAnalytics,
  opts: Pick<RenderByokOptions, "categoryFilter" | "providerFilter" | "configuredOnly"> = {},
): string {
  const entries = buildByokMatrixEntries(bindings, analytics, opts);
  const header = [
    "id",
    "name",
    "category",
    "unit_kind",
    "primary_env",
    "key_source",
    "configured",
    "live_api_supported",
    "live_api_mode",
    "ops",
    "primary_units",
    "usd",
    "pricing_basis",
  ].join(",");
  const rows = entries.map(({ spec, binding, usage }) => [
    spec.id,
    spec.name,
    spec.category,
    spec.unitKind,
    spec.envVars[0],
    binding.source,
    binding.configured,
    spec.liveProbe.supported,
    spec.liveProbe.mode,
    usage?.ops ?? 0,
    usage?.primaryUnitSummary ?? "",
    usage?.usd ?? "",
    usage?.pricingBasis ?? "unpriced",
  ].map(csvCell).join(","));
  return [header, ...rows].join("\n") + "\n";
}
