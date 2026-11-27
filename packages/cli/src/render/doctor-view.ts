// Deep diagnostic Doctor Audit renderer (`vibetrack doctor`).
// Audits:
//   1. VibeTRACKER local store & encryption health
//   2. C0VIBE local usage ledgers (paths, file counts, records, malformed rows)
//   3. All 13 Local Coding CLIs (logs/binaries detected)
//   4. All 37 BYOK provider bindings (strictly masked!) + live-probe readiness
//   5. Actionable setup tips & next commands

import type { C0VibeLedgerSnapshot } from "../adapters/c0vibe-ledger.ts";
import type { ByokKeyBinding } from "../adapters/key-bindings.ts";
import {
  BYOK_CATEGORIES,
  BYOK_PROVIDERS,
  CATEGORY_META,
  type DetectedLocalCli,
} from "../registry/index.ts";
import {
  boxBottom,
  boxDivider,
  boxRow,
  boxSplitRow,
  boxTop,
  createTheme,
  fmtCompact,
  padRightVisible,
  resolveTerminalWidth,
  type Theme,
  type ThemeOptions,
} from "./ansi.ts";

export interface DoctorAuditInput {
  readonly configPath: string;
  readonly configExists: boolean;
  readonly configValid: boolean;
  readonly configError?: string;
  readonly enabledProviders: readonly string[];
  readonly storePath: string;
  readonly storeExists: boolean;
  readonly storeEncrypted: boolean;
  readonly vtRecordCount: number;
  readonly vtRecordError?: string;
  readonly c0vibe: C0VibeLedgerSnapshot;
  readonly localClis: readonly DetectedLocalCli[];
  readonly keyBindings: ReadonlyMap<string, ByokKeyBinding>;
  readonly activeLedgerProviders: ReadonlySet<string>;
}

export interface RenderDoctorAuditOptions extends ThemeOptions {
  readonly width?: number;
}

function healthPill(okState: "ok" | "warn" | "miss", theme: Theme): string {
  if (okState === "ok") return theme.pill("● READY", "emerald");
  if (okState === "warn") return theme.pill("◐ CHECK", "amber");
  return theme.pill("○ NONE ", "muted");
}

function bindingShort(binding: ByokKeyBinding, theme: Theme): string {
  if (binding.source === "env") return theme.emerald(`env:${binding.matchedEnvVar ?? "SET"}`);
  if (binding.source === "vibetracker") return theme.emerald("vt-keyring");
  if (binding.source === "c0vibe") return theme.cyan("c0vibe");
  if (binding.source === "c0vibe-ledger") return theme.amber("ledger");
  return theme.muted("not-set");
}

export function renderDoctorAudit(input: DoctorAuditInput, opts: RenderDoctorAuditOptions = {}): string {
  const width = resolveTerminalWidth(opts.width);
  const theme = createTheme(opts);
  const inner = width - 4;
  const wide = width >= 112;

  const detectedClis = input.localClis.filter((c) => c.logsPresent || c.binaryPresent);
  const byokBindings = BYOK_PROVIDERS.map((spec) => ({
    spec,
    binding: input.keyBindings.get(spec.id)!,
  }));
  const configuredByok = byokBindings.filter((b) => b.binding?.configured);
  const liveReadyByok = byokBindings.filter((b) => b.binding?.liveProbeReady);
  const liveCapableByok = BYOK_PROVIDERS.filter((p) => p.liveProbe.supported).length;

  const lines: string[] = [
    boxTop("VIBE DOCTOR · UNIVERSAL BYOK + C0VIBE + LOCAL CLI AUDIT", "READ-ONLY · ZERO LEAKS", width, theme),
    boxSplitRow(
      [
        `${theme.bold(theme.emerald(`${configuredByok.length}/${BYOK_PROVIDERS.length}`))} ${theme.muted("BYOK set")}`,
        `${theme.bold(theme.sky(`${detectedClis.length}/${input.localClis.length}`))} ${theme.muted("CLIs found")}`,
        `${theme.bold(theme.cyan(`${liveReadyByok.length}/${liveCapableByok}`))} ${theme.muted("live-probe ready")}`,
      ].join(`  ${theme.border("·")}  `),
      theme.muted(`total ${fmtCompact(input.vtRecordCount + input.c0vibe.records.length)} recs`),
      width,
      theme,
    ),
    boxDivider("LOCAL LEDGERS & CONFIG HEALTH", width, theme),
  ];

  const checkRow = (status: "ok" | "warn" | "miss", label: string, detail: string) =>
    boxRow(`${healthPill(status, theme)}  ${padRightVisible(theme.fg(label), 18)} ${theme.slate(detail)}`, width, theme);

  lines.push(
    checkRow(
      input.configExists && input.configValid ? "ok" : input.configValid ? "warn" : "miss",
      "VibeTRACKER Cfg",
      input.configError
        ? `invalid JSON: ${input.configError}`
        : input.configExists
          ? `${input.enabledProviders.length} enabled · ${input.configPath}`
          : "zero-setup default active (run `vibetrack init` to customize)",
    ),
    checkRow(
      input.vtRecordError ? "miss" : input.storeExists ? "ok" : "warn",
      "VibeTRACKER Store",
      input.vtRecordError
        ? `read error: ${input.vtRecordError}`
        : input.storeExists
          ? `${fmtCompact(input.vtRecordCount)} records · ${input.storeEncrypted ? "AES-encrypted" : "JSONL"} · ${input.storePath}`
          : `not created yet (${input.storePath})`,
    ),
    checkRow(
      input.c0vibe.activeRoot ? "ok" : "miss",
      "C0VIBE Root",
      input.c0vibe.activeRoot
        ? `${input.c0vibe.activeRoot} (${input.c0vibe.sources.length} source(s), ${fmtCompact(input.c0vibe.records.length)} AI recs, ${input.c0vibe.configuredByokIds.size} vault key(s))`
        : "no C0VIBE directory detected on this machine",
    ),
  );

  for (const src of input.c0vibe.sources) {
    const label = src.kind === "usage-jsonl"
      ? "  └ usage/*.jsonl"
      : src.kind === "cost-tracker"
        ? "  └ cost_tracker"
        : src.kind === "generated-images"
          ? "  └ c0chat images"
          : "  └ vault keys";
    const info = src.kind === "secure-credentials"
      ? `${src.recordCount} BYOK key name(s) detected (metadata only, values never read)`
      : `${src.fileCount} file(s) · ${fmtCompact(src.recordCount)} AI recs`
        + (src.skippedCountOnly > 0 ? ` · ${fmtCompact(src.skippedCountOnly)} count-only skipped` : "")
        + (src.skippedMalformed > 0 ? ` · ${src.skippedMalformed} malformed` : "");
    lines.push(checkRow(src.recordCount > 0 ? "ok" : "warn", label, info));
  }

  // Local Coding CLIs section
  lines.push(boxDivider(`LOCAL CODING CLIs (${detectedClis.length}/${input.localClis.length} DETECTED)`, width, theme));
  if (wide) {
    const colW = Math.floor((inner - 3) / 2);
    for (let i = 0; i < input.localClis.length; i += 2) {
      const renderCliCell = (cli: DetectedLocalCli | undefined): string => {
        if (!cli) return "";
        const active = input.activeLedgerProviders.has(cli.id);
        const dot = cli.logsPresent ? theme.emerald("●") : cli.binaryPresent ? theme.cyan("◐") : theme.muted("○");
        const tag = cli.logsPresent
          ? (active ? theme.emerald("logs + ledger") : theme.cyan("logs found"))
          : cli.binaryPresent
            ? theme.sky("bin on PATH")
            : theme.muted("not detected");
        return `${dot} ${padRightVisible(theme.fg(cli.id), 14)} ${tag}`;
      };
      const left = padRightVisible(renderCliCell(input.localClis[i]), colW);
      const right = padRightVisible(renderCliCell(input.localClis[i + 1]), colW);
      lines.push(boxRow(`${left} ${theme.border("│")} ${right}`, width, theme));
    }
  } else {
    for (const cli of input.localClis) {
      const active = input.activeLedgerProviders.has(cli.id);
      const dot = cli.logsPresent ? theme.emerald("●") : cli.binaryPresent ? theme.cyan("◐") : theme.muted("○");
      const detail = cli.logsPresent
        ? `${active ? "logs + ledger" : "logs found"} · ${cli.detectedLogPath ?? ""}`
        : cli.binaryPresent
          ? `binary found · ${cli.detectedBinaryPath ?? ""}`
          : "not detected";
      lines.push(boxRow(`${dot} ${padRightVisible(theme.fg(cli.id), 14)} ${theme.slate(detail)}`, width, theme));
    }
  }

  // All 37 BYOK bindings (strictly masked!)
  lines.push(boxDivider(`ALL 37 BYOK PROVIDER BINDINGS (MASKED · ${configuredByok.length} CONFIGURED)`, width, theme));
  for (const cat of BYOK_CATEGORIES) {
    const meta = CATEGORY_META[cat];
    const color = theme.categoryColor(cat);
    const items = byokBindings.filter((b) => b.spec.category === cat);
    const setCount = items.filter((b) => b.binding?.configured).length;
    lines.push(boxRow(`${color(meta.glyph)} ${theme.bold(color(meta.label))} ${theme.muted(`(${setCount}/${items.length} configured)`)}`, width, theme));

    const cols = wide ? 2 : 1;
    const colW = cols === 2 ? Math.floor((inner - 3) / 2) : inner;
    for (let i = 0; i < items.length; i += cols) {
      const formatItem = (item: (typeof items)[number] | undefined): string => {
        if (!item || !item.binding) return "";
        const dot = item.binding.configured
          ? theme.emerald("●")
          : item.binding.source === "c0vibe-ledger" ? theme.amber("◐") : theme.muted("○");
        const probeTag = item.spec.liveProbe.supported
          ? (item.binding.liveProbeReady ? theme.cyan("[live]") : theme.muted("[api]"))
          : theme.muted("[ldg]");
        const idCol = padRightVisible(theme.fg(item.spec.id), 19);
        const bindCol = padRightVisible(bindingShort(item.binding, theme), wide ? 23 : 26);
        return `${dot} ${idCol} ${bindCol} ${probeTag}`;
      };
      if (cols === 2) {
        lines.push(boxRow(
          `${padRightVisible(formatItem(items[i]), colW)} ${theme.border("│")} ${padRightVisible(formatItem(items[i + 1]), colW)}`,
          width,
          theme,
        ));
      } else {
        lines.push(boxRow(formatItem(items[i]), width, theme));
      }
    }
  }

  // Warnings (if any) & Actionable Setup Tips
  if (input.c0vibe.warnings.length) {
    lines.push(boxDivider(`DIAGNOSTIC WARNINGS (${input.c0vibe.warnings.length})`, width, theme));
    for (const w of input.c0vibe.warnings.slice(0, 5)) {
      lines.push(boxRow(`${theme.amber("!")} ${theme.slate(w)}`, width, theme));
    }
  }

  lines.push(boxDivider("ACTIONABLE SETUP TIPS", width, theme));
  const tips: string[] = [];
  if (liveReadyByok.length > 0) {
    tips.push(`Run ${theme.cyan("vibetrack live")} to fetch read-only balances for ${liveReadyByok.length} live-ready BYOK provider(s).`);
  } else {
    tips.push(`Export a BYOK key (e.g. ${theme.cyan("OPENROUTER_API_KEY")} or ${theme.cyan("DEEPSEEK_API_KEY")}) then run ${theme.cyan("vibetrack live")}.`);
  }
  if (input.c0vibe.configuredByokIds.size > 0 && liveReadyByok.length < input.c0vibe.configuredByokIds.size) {
    tips.push(`C0VIBE holds ${input.c0vibe.configuredByokIds.size} encrypted vault key(s) — metadata is read safely without decrypting secrets.`);
  }
  tips.push(`Run ${theme.cyan("vibetrack byok")} for the full 37-provider matrix or ${theme.cyan("vibetrack --since 30d")} for your executive dashboard.`);
  tips.push(`Run ${theme.cyan("vibetrack watch --interval 5")} for a live auto-refreshing terminal cockpit.`);

  for (const tip of tips) {
    lines.push(boxRow(`${theme.emerald("▸")} ${tip}`, width, theme));
  }

  lines.push(boxBottom(width, theme));
  return lines.join("\n");
}

export function buildDoctorAuditPayload(input: DoctorAuditInput): Record<string, unknown> {
  const bindings = BYOK_PROVIDERS.map((spec) => {
    const b = input.keyBindings.get(spec.id);
    return {
      id: spec.id,
      name: spec.name,
      category: spec.category,
      configured: b?.configured ?? false,
      source: b?.source ?? "not-set",
      maskedLabel: b?.maskedLabel ?? "not-set",
      liveProbeSupported: spec.liveProbe.supported,
      liveProbeReady: b?.liveProbeReady ?? false,
      liveProbeReason: b?.liveProbeReason ?? spec.liveProbe.note,
    };
  });
  return {
    schema: "vibetracker.doctor-audit/2.0",
    readOnly: true,
    secretsLeaked: false,
    config: {
      path: input.configPath,
      exists: input.configExists,
      valid: input.configValid,
      enabledCount: input.enabledProviders.length,
    },
    store: {
      path: input.storePath,
      exists: input.storeExists,
      encrypted: input.storeEncrypted,
      recordCount: input.vtRecordCount,
    },
    c0vibe: {
      activeRoot: input.c0vibe.activeRoot ?? null,
      recordCount: input.c0vibe.records.length,
      configuredByokCount: input.c0vibe.configuredByokIds.size,
      sources: input.c0vibe.sources,
      warnings: input.c0vibe.warnings,
    },
    localClis: input.localClis,
    byok: {
      total: BYOK_PROVIDERS.length,
      configured: bindings.filter((b) => b.configured).length,
      liveProbeSupported: bindings.filter((b) => b.liveProbeSupported).length,
      liveProbeReady: bindings.filter((b) => b.liveProbeReady).length,
      providers: bindings,
    },
  };
}
