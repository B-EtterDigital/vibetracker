// Pure Unicode terminal chart primitives:
//   - 8-level vertical sparklines (▁▂▃▄▅▆▇█)
//   - Proportional multi-segment horizontal stacked bars (█▓▒░)
//   - Fractional eighth-block progress meters (▏▎▍▌▋▊▉█)
//   - GitHub-style 7-row calendar activity heatmap with month headers & streak legend

import type { Theme } from "./ansi.ts";

const SPARK_GLYPHS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;
const HEAT_GLYPHS = ["·", "░", "▒", "▓", "█"] as const;
const EIGHTHS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAY_LABELS = ["Mon", "   ", "Wed", "   ", "Fri", "   ", "Sun"] as const;

export function renderSparkline(values: readonly number[], theme: Theme): string {
  if (!values.length) return theme.muted("·".repeat(7));
  const max = Math.max(...values, 0);
  if (max <= 0) return theme.muted("▁".repeat(values.length));

  return values.map((v) => {
    if (!Number.isFinite(v) || v <= 0) return theme.muted("▁");
    const ratio = v / max;
    const idx = Math.min(SPARK_GLYPHS.length - 1, Math.max(0, Math.round(ratio * (SPARK_GLYPHS.length - 1))));
    const glyph = SPARK_GLYPHS[idx];
    if (ratio >= 0.78) return theme.emerald(glyph);
    if (ratio >= 0.42) return theme.cyan(glyph);
    return theme.sky(glyph);
  }).join("");
}

export interface StackedSegment {
  readonly value: number;
  readonly fillChar: string;
  readonly color: (s: string) => string;
}

export function renderStackedBar(segments: readonly StackedSegment[], width: number, theme: Theme): string {
  if (width <= 0) return "";
  const active = segments.filter((seg) => Number.isFinite(seg.value) && seg.value > 0);
  const total = active.reduce((sum, seg) => sum + seg.value, 0);
  if (total <= 0) return theme.muted("░".repeat(width));

  // Allocate integer widths proportionally while guaranteeing at least 1 cell for visible non-zero slices.
  const rawAlloc = active.map((seg) => ({
    seg,
    exact: (seg.value / total) * width,
    cells: Math.max(1, Math.floor((seg.value / total) * width)),
  }));

  let used = rawAlloc.reduce((sum, item) => sum + item.cells, 0);
  while (used > width) {
    const largest = rawAlloc.reduce((best, cur) => (cur.cells > best.cells ? cur : best), rawAlloc[0]);
    if (!largest || largest.cells <= 1) break;
    largest.cells -= 1;
    used -= 1;
  }
  while (used < width) {
    const best = rawAlloc.reduce((acc, cur) => ((cur.exact - cur.cells) > (acc.exact - acc.cells) ? cur : acc), rawAlloc[0]);
    if (!best) break;
    best.cells += 1;
    used += 1;
  }

  return rawAlloc
    .filter((item) => item.cells > 0)
    .map((item) => item.seg.color(item.seg.fillChar.repeat(item.cells)))
    .join("")
    .slice(0);
}

export function renderMeter(ratio: number, width: number, color: (s: string) => string, theme: Theme): string {
  if (width <= 0) return "";
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const totalEighths = Math.round(clamped * width * 8);
  const full = Math.floor(totalEighths / 8);
  const rem = totalEighths % 8;
  const filledStr = "█".repeat(full) + (rem > 0 && full < width ? EIGHTHS[rem] : "");
  const emptyCount = Math.max(0, width - full - (rem > 0 && full < width ? 1 : 0));
  return `${filledStr ? color(filledStr) : ""}${emptyCount > 0 ? theme.muted("·".repeat(emptyCount)) : ""}`;
}

export interface CalendarHeatmapResult {
  readonly lines: string[];
  readonly weeks: number;
  readonly activeDays: number;
  readonly peakDay?: { readonly day: string; readonly value: number };
}

function isoDateUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Render a GitHub-style 7-row (Mon..Sun) × W-week calendar heatmap ending on `endDateIso`.
 * Each week column is 2 chars wide (cell + space), so total grid width is `4 + weeks * 2`.
 */
export function renderCalendarHeatmap(
  dailyValues: ReadonlyMap<string, number>,
  opts: {
    readonly endDateIso: string;
    readonly maxWidth: number;
    readonly theme: Theme;
  },
): CalendarHeatmapResult {
  const { theme } = opts;
  const endMs = Date.parse(`${opts.endDateIso.slice(0, 10)}T00:00:00Z`);
  const safeEndMs = Number.isFinite(endMs) ? endMs : Date.now();
  const maxWeeks = Math.max(8, Math.min(36, Math.floor((opts.maxWidth - 5) / 2)));

  // Align grid end to Sunday of the week containing `safeEndMs` (ISO Monday=0 .. Sunday=6).
  const endDate = new Date(safeEndMs);
  const endDow = (endDate.getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
  const endSundayMs = safeEndMs + (6 - endDow) * 86_400_000;
  const startMondayMs = endSundayMs - (maxWeeks * 7 - 1) * 86_400_000;

  let maxVal = 0;
  let activeDays = 0;
  let peakDay: { day: string; value: number } | undefined;

  const grid: Array<Array<{ day: string; value: number; future: boolean }>> = Array.from({ length: 7 }, () => []);
  for (let w = 0; w < maxWeeks; w++) {
    for (let d = 0; d < 7; d++) {
      const cellMs = startMondayMs + (w * 7 + d) * 86_400_000;
      const day = isoDateUtc(cellMs);
      const future = cellMs > safeEndMs;
      const val = future ? 0 : (dailyValues.get(day) ?? 0);
      if (val > 0) {
        activeDays++;
        if (val > maxVal) {
          maxVal = val;
          peakDay = { day, value: val };
        }
      }
      grid[d].push({ day, value: val, future });
    }
  }

  // Month labels row aligned above the first week column where each month begins.
  const headerChars = new Array<string>(maxWeeks * 2).fill(" ");
  let prevMonth = -1;
  let lastLabelEnd = -1;
  for (let w = 0; w < maxWeeks; w++) {
    const colStartMs = startMondayMs + w * 7 * 86_400_000;
    const m = new Date(colStartMs).getUTCMonth();
    const pos = w * 2;
    if (m !== prevMonth && pos >= lastLabelEnd + 1 && pos + 3 <= headerChars.length) {
      const label = MONTHS[m];
      for (let k = 0; k < 3; k++) headerChars[pos + k] = label[k];
      lastLabelEnd = pos + 3;
      prevMonth = m;
    }
  }

  const lines: string[] = [
    `    ${theme.muted(headerChars.join("").trimEnd())}`,
  ];

  for (let row = 0; row < 7; row++) {
    const cells = grid[row].map((cell) => {
      if (cell.future) return " ";
      if (cell.value <= 0 || maxVal <= 0) return theme.heat(0, HEAT_GLYPHS[0]);
      // Use log-scaled ratio so occasional mega-days don't flatten regular activity to level 1.
      const ratio = Math.log1p(cell.value) / Math.log1p(maxVal);
      const level: 1 | 2 | 3 | 4 = ratio <= 0.25 ? 1 : ratio <= 0.52 ? 2 : ratio <= 0.78 ? 3 : 4;
      return theme.heat(level, HEAT_GLYPHS[level]);
    }).join(" ");
    lines.push(`${theme.muted(DAY_LABELS[row])} ${cells}`);
  }

  const legend = [
    theme.muted("Less "),
    theme.heat(0, "·"), " ",
    theme.heat(1, "░"), " ",
    theme.heat(2, "▒"), " ",
    theme.heat(3, "▓"), " ",
    theme.heat(4, "█"),
    theme.muted(" More"),
  ].join("");
  lines.push(`    ${legend}  ${theme.muted(`${activeDays}d active`)}`);

  return { lines, weeks: maxWeeks, activeDays, ...(peakDay ? { peakDay } : {}) };
}
