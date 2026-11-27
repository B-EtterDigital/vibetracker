// Zero-dependency ANSI truecolor/256-color theme, responsive width calculator,
// ANSI-aware string fitting, and crisp box-drawing layout primitives.
// Honors --no-color, NO_COLOR, FORCE_COLOR, and non-TTY detection.

import type { DashboardCategory } from "../registry/index.ts";

export type ColorMode = "truecolor" | "ansi256" | "none";

export interface ThemeOptions {
  readonly noColor?: boolean;
  readonly forceColor?: boolean;
  readonly isTTY?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface Theme {
  readonly mode: ColorMode;
  readonly bold: (s: string) => string;
  readonly dim: (s: string) => string;
  readonly fg: (s: string) => string;
  readonly muted: (s: string) => string;
  readonly border: (s: string) => string;
  readonly cyan: (s: string) => string;
  readonly emerald: (s: string) => string;
  readonly amber: (s: string) => string;
  readonly coral: (s: string) => string;
  readonly sky: (s: string) => string;
  readonly slate: (s: string) => string;
  readonly pill: (text: string, tone: "emerald" | "cyan" | "amber" | "coral" | "sky" | "muted") => string;
  readonly categoryColor: (cat: DashboardCategory) => (s: string) => string;
  readonly heat: (level: 0 | 1 | 2 | 3 | 4, s: string) => string;
}

const ANSI_RE = /\x1b\[[0-9;]*m/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

/** Visible column count of a string (using unambiguous wcwidth=1 terminal glyphs). */
export function visibleLength(text: string): number {
  return [...stripAnsi(text)].length;
}

export function resolveColorMode(opts: ThemeOptions = {}): ColorMode {
  const env = opts.env ?? process.env;
  if (opts.noColor) return "none";
  if (opts.forceColor) return "truecolor";
  if (env.NO_COLOR != null && env.NO_COLOR !== "") return "none";
  if (env.TERM === "dumb") return "none";
  const envForce = env.FORCE_COLOR != null && env.FORCE_COLOR !== "" && env.FORCE_COLOR !== "0";
  const tty = opts.isTTY ?? (process.stdout.isTTY === true);
  if (!tty && !envForce) return "none";
  const colorTerm = (env.COLORTERM ?? "").toLowerCase();
  if (colorTerm.includes("truecolor") || colorTerm.includes("24bit") || envForce) return "truecolor";
  return "ansi256";
}

export function createTheme(opts: ThemeOptions = {}): Theme {
  const mode = resolveColorMode(opts);
  const wrap = (open: string, s: string): string => (mode === "none" ? s : `${open}${s}\x1b[0m`);
  const fg = (r: number, g: number, b: number, c256: number) => (s: string): string => {
    if (mode === "none") return s;
    return mode === "truecolor" ? `\x1b[38;2;${r};${g};${b}m${s}\x1b[0m` : `\x1b[38;5;${c256}m${s}\x1b[0m`;
  };
  const boldFg = (r: number, g: number, b: number, c256: number) => (s: string): string => {
    if (mode === "none") return s;
    return mode === "truecolor" ? `\x1b[1;38;2;${r};${g};${b}m${s}\x1b[0m` : `\x1b[1;38;5;${c256}m${s}\x1b[0m`;
  };

  const cyan = fg(34, 211, 238, 44);
  const emerald = fg(52, 211, 153, 78);
  const amber = fg(251, 191, 36, 220);
  const coral = fg(251, 113, 133, 210);
  const sky = fg(96, 165, 250, 75);
  const slate = fg(148, 163, 184, 246);
  const muted = fg(100, 116, 139, 242);
  const border = fg(71, 85, 105, 240);
  const primaryFg = fg(241, 245, 249, 255);

  const heatScale: readonly ((s: string) => string)[] = [
    fg(71, 85, 105, 238),    // 0: inactive
    fg(20, 83, 45, 22),      // 1: low
    fg(21, 128, 61, 28),     // 2: medium
    fg(34, 197, 94, 40),     // 3: high
    fg(110, 231, 183, 85),   // 4: peak
  ];

  const pillTones = {
    emerald: boldFg(52, 211, 153, 78),
    cyan: boldFg(34, 211, 238, 44),
    amber: boldFg(251, 191, 36, 220),
    coral: boldFg(251, 113, 133, 210),
    sky: boldFg(96, 165, 250, 75),
    muted,
  };

  return {
    mode,
    bold: (s) => wrap("\x1b[1m", s),
    dim: (s) => wrap("\x1b[2m", s),
    fg: primaryFg,
    muted,
    border,
    cyan,
    emerald,
    amber,
    coral,
    sky,
    slate,
    pill: (text, tone) => pillTones[tone](text),
    categoryColor: (cat) => {
      if (cat === "cli") return sky;
      if (cat === "chat") return cyan;
      if (cat === "media") return amber;
      if (cat === "audio") return coral;
      return emerald;
    },
    heat: (level, s) => heatScale[level](s),
  };
}

export function resolveTerminalWidth(explicitWidth?: number): number {
  const raw = explicitWidth ?? process.stdout.columns ?? 108;
  if (!Number.isFinite(raw)) return 108;
  return Math.max(76, Math.min(144, Math.floor(raw)));
}

/** Truncate a styled or plain string to at most `maxWidth` visible columns, preserving ANSI reset. */
export function truncateVisible(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (visibleLength(text) <= maxWidth) return text;
  if (maxWidth === 1) return "…";

  const target = maxWidth - 1;
  let out = "";
  let visible = 0;
  let i = 0;
  let sawAnsi = false;

  while (i < text.length && visible < target) {
    if (text[i] === "\x1b" && text[i + 1] === "[") {
      const mIdx = text.indexOf("m", i);
      if (mIdx !== -1) {
        out += text.slice(i, mIdx + 1);
        sawAnsi = true;
        i = mIdx + 1;
        continue;
      }
    }
    const cp = text.codePointAt(i);
    if (cp == null) break;
    const ch = String.fromCodePoint(cp);
    out += ch;
    visible += 1;
    i += ch.length;
  }

  return sawAnsi ? `${out}\x1b[0m…` : `${out}…`;
}

export function padRightVisible(text: string, width: number): string {
  const clipped = truncateVisible(text, width);
  const pad = Math.max(0, width - visibleLength(clipped));
  return clipped + " ".repeat(pad);
}

export function padLeftVisible(text: string, width: number): string {
  const clipped = truncateVisible(text, width);
  const pad = Math.max(0, width - visibleLength(clipped));
  return " ".repeat(pad) + clipped;
}

export function boxTop(title: string, rightTag: string, width: number, theme: Theme): string {
  const inner = width - 2;
  const leftText = title ? `─ ${theme.bold(theme.cyan(title))} ` : "─";
  const rightText = rightTag ? ` ${theme.muted(rightTag)} ─` : "─";
  const used = visibleLength(leftText) + visibleLength(rightText);
  if (used >= inner) {
    const availTitle = Math.max(4, inner - visibleLength(rightText) - 4);
    const shortLeft = `─ ${theme.bold(theme.cyan(truncateVisible(title, availTitle)))} `;
    const fill = Math.max(0, inner - visibleLength(shortLeft) - visibleLength(rightText));
    return `${theme.border("╭")}${shortLeft}${theme.border("─".repeat(fill))}${rightText}${theme.border("╮")}`;
  }
  const fill = inner - used;
  return `${theme.border("╭")}${leftText}${theme.border("─".repeat(fill))}${rightText}${theme.border("╮")}`;
}

export function boxDivider(title: string, width: number, theme: Theme): string {
  const inner = width - 2;
  if (!title) return `${theme.border("├")}${theme.border("─".repeat(inner))}${theme.border("┤")}`;
  const label = `─ ${theme.bold(theme.slate(title))} `;
  const fill = Math.max(0, inner - visibleLength(label));
  return `${theme.border("├")}${label}${theme.border("─".repeat(fill))}${theme.border("┤")}`;
}

export function boxBottom(width: number, theme: Theme): string {
  return `${theme.border("╰")}${theme.border("─".repeat(width - 2))}${theme.border("╯")}`;
}

export function boxRow(content: string, width: number, theme: Theme): string {
  const inner = width - 4;
  return `${theme.border("│")} ${padRightVisible(content, inner)} ${theme.border("│")}`;
}

export function boxSplitRow(left: string, right: string, width: number, theme: Theme): string {
  const inner = width - 4;
  const rightLen = visibleLength(right);
  const leftMax = Math.max(1, inner - rightLen - 1);
  const clippedLeft = truncateVisible(left, leftMax);
  const gap = Math.max(1, inner - visibleLength(clippedLeft) - rightLen);
  return `${theme.border("│")} ${clippedLeft}${" ".repeat(gap)}${right} ${theme.border("│")}`;
}

export function fmtUsd(value: number | undefined, fallback = "—"): string {
  if (value == null || !Number.isFinite(value)) return fallback;
  if (value >= 1000) {
    return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (value > 0 && value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

export function fmtCompact(value: number): string {
  if (!Number.isFinite(value) || value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${(value / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(value / 1e9).toFixed(abs >= 1e10 ? 1 : 2)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(abs >= 1e7 ? 1 : 2)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(abs >= 1e4 ? 1 : 1)}K`;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function fmtPct(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0.0%";
  if (value < 0.1) return "<0.1%";
  if (value >= 99.95) return "100%";
  return `${value.toFixed(1)}%`;
}

export function csvCell(value: unknown): string {
  if (value == null) return "";
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replaceAll("\"", "\"\"")}"` : s;
}
