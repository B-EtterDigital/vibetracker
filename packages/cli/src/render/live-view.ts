// Opt-in Live BYOK Read-Only Balance / Quota Probe renderer (`vibetrack live` / `--live`).

import type { LiveProbeResult, LiveProbeStatus, LiveProbeSummary } from "../live/probe.ts";
import {
  boxBottom,
  boxDivider,
  boxRow,
  boxSplitRow,
  boxTop,
  createTheme,
  csvCell,
  padLeftVisible,
  padRightVisible,
  resolveTerminalWidth,
  type Theme,
  type ThemeOptions,
} from "./ansi.ts";

export interface RenderLiveProbeOptions extends ThemeOptions {
  readonly width?: number;
  readonly totalByokProviders?: number;
}

function statusPill(status: LiveProbeStatus, theme: Theme): string {
  switch (status) {
    case "OK":
      return theme.pill("● OK", "emerald");
    case "NO_LIVE_API":
      return theme.pill("○ NO_LIVE_API", "muted");
    case "UNAUTHORIZED":
      return theme.pill("✗ UNAUTH", "coral");
    case "TIMEOUT":
      return theme.pill("! TIMEOUT", "amber");
    case "RATE_LIMITED":
      return theme.pill("! 429_LIMIT", "amber");
    case "NOT_CONFIGURED":
      return theme.pill("· NOT_SET", "muted");
    default:
      return theme.pill("✗ ERROR", "coral");
  }
}

export function renderLiveProbeReport(summary: LiveProbeSummary, opts: RenderLiveProbeOptions = {}): string {
  const width = resolveTerminalWidth(opts.width);
  const theme = createTheme(opts);
  const inner = width - 4;
  const narrow = width < 96;
  const c = summary.counts;

  const lines: string[] = [
    boxTop("VIBE LIVE · READ-ONLY BYOK BALANCE & QUOTA PROBE", `${summary.elapsedMs}ms · GET ONLY`, width, theme),
    boxSplitRow(
      [
        `${theme.emerald(`${c.ok} OK`)}`,
        `${theme.muted(`${c.noLiveApi} NO_LIVE_API`)}`,
        `${c.unauthorized > 0 ? theme.coral(`${c.unauthorized} UNAUTH`) : theme.muted("0 UNAUTH")}`,
        `${c.timeout > 0 ? theme.amber(`${c.timeout} TIMEOUT`) : theme.muted("0 TIMEOUT")}`,
        ...(c.error > 0 ? [theme.coral(`${c.error} ERR`)] : []),
      ].join(`  ${theme.border("·")}  `),
      theme.muted(`timeout ${summary.timeoutMs}ms · conc ${summary.concurrency}`),
      width,
      theme,
    ),
    boxDivider(`PROBED PROVIDERS (${c.total})`, width, theme),
  ];

  if (!summary.results.length) {
    lines.push(
      boxRow(theme.slate("No BYOK API keys detected in environment or VibeTRACKER keyring."), width, theme),
      boxRow(theme.muted("Export any BYOK key (e.g. OPENROUTER_API_KEY, DEEPSEEK_API_KEY, ELEVENLABS_API_KEY)"), width, theme),
      boxRow(theme.muted("or pass `--all` to inspect live-probe readiness across all 37 BYOK providers."), width, theme),
      boxBottom(width, theme),
    );
    return lines.join("\n");
  }

  const provW = narrow ? 13 : 16;
  const statW = narrow ? 13 : 14;
  const latW = 7;
  const srcW = narrow ? 0 : 20;
  const detailW = Math.max(18, inner - provW - statW - latW - srcW - (narrow ? 3 : 4));

  const head = [
    padRightVisible(theme.muted("PROVIDER"), provW),
    padRightVisible(theme.muted("STATUS"), statW),
    padLeftVisible(theme.muted("LATENCY"), latW),
    padRightVisible(theme.muted("BALANCE / QUOTA / DETAIL"), detailW),
    ...(!narrow ? [padRightVisible(theme.muted("KEY SOURCE"), srcW)] : []),
  ].join(" ");
  lines.push(boxRow(head, width, theme));

  for (const r of summary.results) {
    const color = theme.categoryColor(r.category);
    const latText = r.latencyMs > 0 ? theme.slate(`${r.latencyMs}ms`) : theme.muted("—");
    const info = r.balanceText
      ? `${theme.bold(theme.emerald(r.balanceText))} ${theme.muted(`· ${r.detail}`)}`
      : theme.slate(r.detail);
    const parts = [
      padRightVisible(`${color("▸")} ${theme.fg(r.providerId)}`, provW),
      padRightVisible(statusPill(r.status, theme), statW),
      padLeftVisible(latText, latW),
      padRightVisible(info, detailW),
    ];
    if (!narrow) {
      parts.push(padRightVisible(theme.muted(r.keySource), srcW));
    }
    lines.push(boxRow(parts.join(" "), width, theme));
  }

  const unprobed = opts.totalByokProviders != null ? Math.max(0, opts.totalByokProviders - c.total) : 0;
  lines.push(
    boxDivider("", width, theme),
    boxSplitRow(
      theme.muted(unprobed > 0
        ? `${unprobed} unconfigured provider(s) skipped · run \`vibetrack byok\` to view all 37`
        : "Strictly read-only GET · secrets scrubbed from all output & error paths"),
      theme.emerald("ZERO KEY LEAK"),
      width,
      theme,
    ),
    boxBottom(width, theme),
  );

  return lines.join("\n");
}

export function renderLiveProbeCsv(results: readonly LiveProbeResult[]): string {
  const header = [
    "provider",
    "name",
    "category",
    "status",
    "http_status",
    "latency_ms",
    "key_source",
    "balance_text",
    "remaining_usd",
    "remaining_credits",
    "used_usd",
    "detail",
  ].join(",");
  const rows = results.map((r) => [
    r.providerId,
    r.providerName,
    r.category,
    r.status,
    r.httpStatus ?? "",
    r.latencyMs,
    r.keySource,
    r.balanceText ?? "",
    r.remainingUsd ?? "",
    r.remainingCredits ?? "",
    r.usedUsd ?? "",
    r.detail,
  ].map(csvCell).join(","));
  return [header, ...rows].join("\n") + "\n";
}
