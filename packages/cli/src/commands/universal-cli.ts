// Command handlers for the Universal BYOK + Local CLI v2 experience:
//   - `vibetrack` / `vibetrack stats` / `vibetrack dashboard`
//   - `vibetrack byok` / `vibetrack --byok`
//   - `vibetrack live` / `vibetrack --live`
//   - `vibetrack watch`
//   - `vibetrack doctor`

import { existsSync } from "node:fs";
import type { NormalizedRecord } from "../../../core/src/schema/record.ts";
import { filterRecords, parseSince, type RecordFilter } from "../../../core/src/filter.ts";
import { readRecords } from "../../../core/src/store/jsonl.ts";
import type { ProviderCreds } from "../../../adapters/src/index.ts";
import {
  inspectByokKeyBindings,
  mergeUnifiedLedger,
  type ByokKeyBinding,
  type UnifiedLedgerResult,
} from "../adapters/index.ts";
import { runLiveProbes, type ProbeFetch } from "../live/index.ts";
import {
  BYOK_CATEGORIES,
  BYOK_PROVIDERS,
  DASHBOARD_CATEGORIES,
  canonicalProviderId,
  detectLocalClis,
  type ByokCategory,
  type DashboardCategory,
} from "../registry/index.ts";
import {
  buildByokJson,
  buildDashboardJson,
  buildDoctorAuditPayload,
  computeDashboardAnalytics,
  renderByokCsv,
  renderByokMatrix,
  renderDashboard,
  renderDashboardCsv,
  renderDoctorAudit,
  renderLiveProbeCsv,
  renderLiveProbeReport,
  type SortMode,
} from "../render/index.ts";
import type { VtConfig } from "../config.ts";

export interface UniversalCliEnv {
  readonly storePath: string;
  readonly configPath: string;
  readonly loadConfigSafe: () => { config: VtConfig; valid: boolean; error?: string };
  readonly resolveVtCreds: (providerId: string, cfg?: VtConfig) => ProviderCreds;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly c0vibeRoots?: readonly string[];
  readonly homeDir?: string;
  readonly fetchImpl?: ProbeFetch;
  readonly isTTY?: boolean;
  readonly columns?: number;
}

function flagValue(argv: readonly string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1];
  const prefix = `${name}=`;
  const eq = argv.find((arg) => arg.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : undefined;
}

function multiFlag(argv: readonly string[], name: string): string[] | undefined {
  const val = flagValue(argv, name);
  if (!val) return undefined;
  const list = val.split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : undefined;
}

export function parseSortMode(argv: readonly string[]): SortMode {
  const raw = flagValue(argv, "--sort")?.toLowerCase();
  if (raw === "usage" || raw === "recent" || raw === "cost") return raw;
  return "cost";
}

export function parseDashboardCategory(argv: readonly string[]): DashboardCategory | undefined {
  const raw = flagValue(argv, "--category")?.toLowerCase();
  if (!raw) return undefined;
  if ((DASHBOARD_CATEGORIES as readonly string[]).includes(raw)) return raw as DashboardCategory;
  if (raw === "llm") return "chat";
  if (raw === "image" || raw === "video" || raw === "3d") return "media";
  if (raw === "music" || raw === "voice") return "audio";
  if (raw === "coding") return "cli";
  if (raw === "other" || raw === "vectors" || raw === "shop") return "utility";
  return undefined;
}

export function parseByokCategory(argv: readonly string[]): ByokCategory | undefined {
  const raw = parseDashboardCategory(argv);
  if (raw && (BYOK_CATEGORIES as readonly string[]).includes(raw)) return raw as ByokCategory;
  return undefined;
}

export function parsePositiveIntFlag(argv: readonly string[], name: string): number | undefined {
  const raw = flagValue(argv, name);
  if (raw == null) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`);
  return Math.floor(n);
}

function parseWindowFilter(argv: readonly string[]): { filter: RecordFilter; sinceLabel?: string } {
  const since = flagValue(argv, "--since");
  const from = since && since.toLowerCase() !== "all" ? parseSince(since) : flagValue(argv, "--from");
  const to = flagValue(argv, "--to");
  const minUsdRaw = flagValue(argv, "--min-usd");
  const filter: RecordFilter = {
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(multiFlag(argv, "--model") ? { models: multiFlag(argv, "--model") } : {}),
    ...(multiFlag(argv, "--account") ? { accounts: multiFlag(argv, "--account") } : {}),
    ...(multiFlag(argv, "--profile") ? { profiles: multiFlag(argv, "--profile") } : {}),
    ...(multiFlag(argv, "--team") ? { teams: multiFlag(argv, "--team") } : {}),
    ...(minUsdRaw != null ? { minUsd: Number(minUsdRaw) } : {}),
  };
  return {
    filter,
    ...(since ? { sinceLabel: since.toUpperCase() } : {}),
  };
}

function safeReadVtRecords(storePath: string): { records: NormalizedRecord[]; error?: string } {
  try {
    return { records: readRecords(storePath) };
  } catch (err) {
    return { records: [], error: err instanceof Error ? err.message : String(err) };
  }
}

function loadUniversalContext(
  argv: readonly string[],
  cliEnv: UniversalCliEnv,
  opts: { readonly readKeyring?: boolean } = {},
): {
  readonly unified: UnifiedLedgerResult;
  readonly vtError?: string;
  readonly cfgState: { config: VtConfig; valid: boolean; error?: string };
  readonly keyBindings: Map<string, ByokKeyBinding>;
  readonly enabledVtCredsLookup: (id: string) => ProviderCreds | undefined;
} {
  const cfgState = cliEnv.loadConfigSafe();
  const vt = safeReadVtRecords(cliEnv.storePath);
  const unified = mergeUnifiedLedger(vt.records, {
    enabled: !argv.includes("--no-c0vibe"),
    ...(cliEnv.c0vibeRoots ? { roots: cliEnv.c0vibeRoots } : {}),
    ...(cliEnv.homeDir ? { homeDir: cliEnv.homeDir } : {}),
  });
  const vtConfiguredIds = new Set(cfgState.config.enabled);
  const enabledVtCredsLookup = (id: string): ProviderCreds | undefined => {
    if (!vtConfiguredIds.has(id)) return undefined;
    return cliEnv.resolveVtCreds(id, cfgState.config);
  };
  const keyBindings = inspectByokKeyBindings({
    env: cliEnv.env ?? process.env,
    c0vibeConfiguredIds: unified.c0vibe.configuredByokIds,
    c0vibeLedgerProviderIds: unified.c0vibeLedgerProviderIds,
    vtConfiguredIds,
    ...(opts.readKeyring ? { vtCredsLookup: enabledVtCredsLookup } : {}),
  });
  return {
    unified,
    ...(vt.error ? { vtError: vt.error } : {}),
    cfgState,
    keyBindings,
    enabledVtCredsLookup,
  };
}

function renderOpts(argv: readonly string[], cliEnv: UniversalCliEnv) {
  const width = parsePositiveIntFlag(argv, "--width") ?? cliEnv.columns;
  const noColor = argv.includes("--no-color") || argv.includes("--plain");
  return {
    ...(width != null ? { width } : {}),
    noColor,
    ...(cliEnv.isTTY != null ? { isTTY: cliEnv.isTTY } : {}),
    ...(cliEnv.env ? { env: cliEnv.env } : {}),
  };
}

export function runUniversalStats(argv: readonly string[], cliEnv: UniversalCliEnv): string {
  const { unified, keyBindings } = loadUniversalContext(argv, cliEnv);
  const { filter, sinceLabel } = parseWindowFilter(argv);
  const windowed = filterRecords(unified.records, filter);
  const sort = parseSortMode(argv);
  const categoryFilter = parseDashboardCategory(argv);
  const providerFilter = multiFlag(argv, "--provider");

  const analytics = computeDashboardAnalytics(windowed, {
    sort,
    categoryFilter,
    providerFilter,
    keyBindings,
  });

  if (argv.includes("--json")) return JSON.stringify(buildDashboardJson(analytics), null, 2);
  if (argv.includes("--csv")) return renderDashboardCsv(analytics).trimEnd();

  const filterParts: string[] = [];
  if (categoryFilter) filterParts.push(`category=${categoryFilter}`);
  if (providerFilter?.length) filterParts.push(`provider=${providerFilter.join(",")}`);
  if (sinceLabel) filterParts.push(`since=${sinceLabel.toLowerCase()}`);

  return renderDashboard(analytics, {
    ...renderOpts(argv, cliEnv),
    sort,
    ...(sinceLabel ? { sinceLabel } : {}),
    ...(filterParts.length ? { filterLabel: filterParts.join(" · ") } : {}),
  });
}

export function runUniversalByok(argv: readonly string[], cliEnv: UniversalCliEnv): string {
  const { unified, keyBindings } = loadUniversalContext(argv, cliEnv);
  const { filter } = parseWindowFilter(argv);
  const windowed = filterRecords(unified.records, filter);
  const analytics = computeDashboardAnalytics(windowed, { keyBindings });

  const categoryFilter = parseByokCategory(argv);
  const providerFilter = multiFlag(argv, "--provider");
  const configuredOnly = argv.includes("--configured");

  if (argv.includes("--json")) {
    return JSON.stringify(buildByokJson(keyBindings, analytics, { categoryFilter, providerFilter, configuredOnly }), null, 2);
  }
  if (argv.includes("--csv")) {
    return renderByokCsv(keyBindings, analytics, { categoryFilter, providerFilter, configuredOnly }).trimEnd();
  }

  return renderByokMatrix(keyBindings, analytics, {
    ...renderOpts(argv, cliEnv),
    categoryFilter,
    providerFilter,
    configuredOnly,
  });
}

export async function runUniversalLiveProbe(argv: readonly string[], cliEnv: UniversalCliEnv): Promise<string> {
  const { keyBindings, enabledVtCredsLookup } = loadUniversalContext(argv, cliEnv, { readKeyring: true });
  const categoryFilter = parseByokCategory(argv);
  const providerFilter = multiFlag(argv, "--provider")?.map((p) => canonicalProviderId(p));
  const includeUnconfigured = argv.includes("--all") || Boolean(providerFilter?.length);

  const selectedProviders = BYOK_PROVIDERS.filter((spec) => {
    if (categoryFilter && spec.category !== categoryFilter) return false;
    if (providerFilter?.length && !providerFilter.includes(spec.id)) return false;
    return true;
  });

  const timeoutMs = parsePositiveIntFlag(argv, "--timeout") ?? 4_000;
  const concurrency = parsePositiveIntFlag(argv, "--concurrency") ?? 6;

  const summary = await runLiveProbes({
    providers: selectedProviders,
    bindings: keyBindings,
    env: cliEnv.env ?? process.env,
    vtCredsLookup: enabledVtCredsLookup,
    fetchImpl: cliEnv.fetchImpl,
    timeoutMs,
    concurrency,
    includeUnconfigured,
  });

  if (argv.includes("--json")) return JSON.stringify(summary, null, 2);
  if (argv.includes("--csv")) return renderLiveProbeCsv(summary.results).trimEnd();

  return renderLiveProbeReport(summary, {
    ...renderOpts(argv, cliEnv),
    totalByokProviders: selectedProviders.length,
  });
}

export function runUniversalDoctor(argv: readonly string[], cliEnv: UniversalCliEnv): string {
  const { unified, vtError, cfgState, keyBindings } = loadUniversalContext(argv, cliEnv);
  const localClis = detectLocalClis({
    homeDir: cliEnv.homeDir,
    pathEnv: (cliEnv.env ?? process.env).PATH ?? "",
  });
  const activeLedgerProviders = new Set(unified.records.map((r) => canonicalProviderId(r.provider)));

  const auditInput = {
    configPath: cliEnv.configPath,
    configExists: existsSync(cliEnv.configPath),
    configValid: cfgState.valid,
    ...(cfgState.error ? { configError: cfgState.error } : {}),
    enabledProviders: cfgState.config.enabled,
    storePath: cliEnv.storePath,
    storeExists: existsSync(cliEnv.storePath),
    storeEncrypted: cliEnv.storePath.endsWith(".enc"),
    vtRecordCount: unified.vtRecordCount,
    ...(vtError ? { vtRecordError: vtError } : {}),
    c0vibe: unified.c0vibe,
    localClis,
    keyBindings,
    activeLedgerProviders,
  };

  if (argv.includes("--json")) return JSON.stringify(buildDoctorAuditPayload(auditInput), null, 2);
  return renderDoctorAudit(auditInput, renderOpts(argv, cliEnv));
}

export async function runUniversalWatch(argv: readonly string[], cliEnv: UniversalCliEnv): Promise<void> {
  const intervalRaw = flagValue(argv, "--interval");
  const intervalSeconds = intervalRaw != null ? Number(intervalRaw) : 5;
  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0 || intervalSeconds > 300) {
    throw new Error("--interval must be a positive number between 1 and 300 seconds");
  }
  const interactive = cliEnv.isTTY ?? (process.stdout.isTTY === true);
  const once = argv.includes("--once") || !interactive;

  const sort = parseSortMode(argv);
  const categoryFilter = parseDashboardCategory(argv);
  const providerFilter = multiFlag(argv, "--provider");
  const { filter, sinceLabel } = parseWindowFilter(argv);

  let frame = 0;
  const drawFrame = (): string => {
    const { unified, keyBindings } = loadUniversalContext(argv, cliEnv);
    const windowed = filterRecords(unified.records, filter);
    const analytics = computeDashboardAnalytics(windowed, {
      sort,
      categoryFilter,
      providerFilter,
      keyBindings,
    });
    return renderDashboard(analytics, {
      ...renderOpts(argv, cliEnv),
      sort,
      ...(sinceLabel ? { sinceLabel } : {}),
      watchMeta: { frame: ++frame, intervalSeconds },
    });
  };

  if (once) {
    console.log(drawFrame());
    return;
  }

  // Enter alternate screen buffer and hide cursor; guarantee clean restore on Ctrl+C / SIGTERM.
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  try {
    const paint = () => {
      const output = drawFrame();
      process.stdout.write(`\x1b[H\x1b[2J${output}\n`);
    };
    paint();
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const tick = () => {
        try { paint(); }
        catch (err) { finish(err); }
      };
      const timer = setInterval(tick, intervalSeconds * 1_000);
      const onResize = () => tick();
      const cleanup = () => {
        clearInterval(timer);
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        process.stdout.off("resize", onResize);
      };
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err != null) reject(err);
        else resolve();
      };
      const stop = () => finish();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      process.stdout.on("resize", onResize);
    });
  } finally {
    process.stdout.write("\x1b[?25h\x1b[?1049l");
  }
}
