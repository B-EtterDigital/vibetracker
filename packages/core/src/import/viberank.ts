// viberank.app profile -> ImportedHistory.
//
// A public Viberank profile page (https://www.viberank.app/profile/<handle>) carries its data in
// the page itself, as Next.js flight chunks: `self.__next_f.push([1,"..."])`. Two objects matter:
//
//   { "daily": [ { "date": "2026-07-13", "total": 3423.82, "byModel": { "gpt-5.6-sol": 1663.07 } } ],
//     "colorByModel": { ... } }
//   { "username": "...", "handle": "...", "rank": 5, "totalCost": 509278.38, "totalTokens": 650518372841 }
//
// `total` is the day's API-equivalent cost in USD and `byModel` splits it by model. Older days
// have an empty `byModel`. Tokens are stated for the lifetime only, never per day.
//
// The same parser reads a JSON document that has a `daily` array of that shape, so a saved
// export works too. It reads what is there and nothing else: a day that is not listed is not
// invented, and a per-day token count is never derived from the lifetime figure.

import {
  MAX_IMPORT_DAYS,
  MAX_INPUT_CHARS,
  MAX_MODELS_PER_DAY,
  cleanModelName,
  importFailure,
  isAmount,
  isIsoDay,
  type ImportResult,
  type ImportedDay,
  type ImportedModelCost,
} from "./types.ts";

// GitHub login rules, which is what a Viberank handle is: letters, digits and single hyphens,
// 1 to 39 characters, no hyphen at either end.
const HANDLE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/**
 * The handle a person meant, from whatever they pasted: a profile URL, "@handle" or a bare
 * handle. Null when it is none of those. Only viberank.app URLs are accepted, so this can
 * never be turned into a fetch of some other host.
 */
export function viberankHandleFrom(input: string): string | null {
  const text = (input ?? "").trim();
  if (!text || text.length > 300) return null;
  const url = /^https?:\/\/(?:www\.)?viberank\.app\/profile\/([^/?#\s]+)\/?(?:[?#].*)?$/i.exec(text);
  // A handle is plain letters, digits and hyphens, so a percent-escaped path is never one.
  const candidate = url ? url[1] : text.replace(/^@/, "");
  return HANDLE.test(candidate) ? candidate : null;
}

/** The one URL a handle is fetched from. Callers fetch this and nothing else. */
export function viberankProfileUrl(handle: string): string {
  return `https://www.viberank.app/profile/${encodeURIComponent(handle)}`;
}

// ---- reading the page ------------------------------------------------------------------------

const FLIGHT_CHUNK = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;

/** The text of every flight chunk in the page, joined. Empty when the page has none. */
function flightText(html: string): string {
  let out = "";
  for (const match of html.matchAll(FLIGHT_CHUNK)) {
    try {
      out += JSON.parse(match[1]) as string;
    } catch {
      // One unreadable chunk does not stop the rest; if the data sat in it, the object
      // search below finds nothing and the caller is told the format changed.
      continue;
    }
  }
  return out;
}

/** The JSON object that encloses position `at`, read with string awareness. Null if unbalanced. */
function enclosingObject(text: string, at: number): unknown {
  let depth = 0;
  let start = -1;
  for (let i = at; i >= 0; i -= 1) {
    const ch = text[i];
    if (ch === "}") depth += 1;
    else if (ch === "{") {
      if (depth === 0) { start = i; break; }
      depth -= 1;
    }
  }
  if (start < 0) return null;
  depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null; // looked like an object and is not valid JSON
        }
      }
    }
  }
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function findObjectWith(text: string, marker: string): Record<string, unknown> | null {
  const at = text.indexOf(marker);
  return at < 0 ? null : record(enclosingObject(text, at));
}

// ---- the daily list ---------------------------------------------------------------------------

function readDays(raw: unknown, warnings: string[]): ImportedDay[] {
  if (!Array.isArray(raw)) return [];
  const byDate = new Map<string, ImportedDay>();
  let skipped = 0;
  for (const item of raw.slice(0, MAX_IMPORT_DAYS)) {
    const row = record(item);
    if (!row || !isIsoDay(row.date) || !isAmount(row.total)) { skipped += 1; continue; }
    const models: ImportedModelCost[] = [];
    const split = record(row.byModel);
    if (split) {
      for (const [name, value] of Object.entries(split).slice(0, MAX_MODELS_PER_DAY)) {
        const model = cleanModelName(name);
        if (model && isAmount(value) && value > 0) models.push({ model, usd: value });
      }
    }
    models.sort((a, b) => b.usd - a.usd || a.model.localeCompare(b.model));
    // A date listed twice is read once: the first entry stands.
    // Viberank states tokens for the lifetime only, never for a day.
    if (!byDate.has(row.date)) byDate.set(row.date, { date: row.date, usd: row.total, tokens: null, models });
    else skipped += 1;
  }
  if (raw.length > MAX_IMPORT_DAYS) warnings.push(`Only the first ${MAX_IMPORT_DAYS} days were read.`);
  if (skipped > 0) warnings.push(`${skipped} ${skipped === 1 ? "entry was" : "entries were"} unreadable and left out.`);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Parse a Viberank profile page, or a JSON document with the same `daily` list.
 * `handle` is the profile that was asked for; it is used when the input does not name one.
 */
export function parseViberankProfile(input: string, handle?: string | null): ImportResult {
  const text = input ?? "";
  if (!text.trim()) return importFailure("empty_input", "Nothing to read. Paste a Viberank profile link or its page.");
  if (text.length > MAX_INPUT_CHARS) return importFailure("not_this_source", "That is too large to be a Viberank profile.");

  // A saved JSON export is read directly; a page is read through its flight chunks.
  const trimmed = text.trimStart();
  const isJson = trimmed.startsWith("{") || trimmed.startsWith("[");
  const body = isJson ? trimmed : flightText(text);
  const looksLikeViberank = isJson || /viberank/i.test(text);

  const dailyHolder = body ? findObjectWith(body, '"daily":[') : null;
  const header = body ? findObjectWith(body, '"totalCost":') : null;
  const statedHandle = typeof header?.handle === "string" && HANDLE.test(header.handle)
    ? header.handle
    : typeof header?.username === "string" && HANDLE.test(header.username) ? header.username : null;

  if (!dailyHolder) {
    if (!looksLikeViberank) {
      return importFailure("not_this_source", "This is not a Viberank profile. Paste a link like https://www.viberank.app/profile/your-handle.");
    }
    if (!header && /profile_not_found|profile not found/i.test(body || text)) {
      return importFailure("profile_not_found", `Viberank has no public profile for ${handle ? `"${handle}"` : "that handle"}. Check the spelling, or make the profile public.`);
    }
    return importFailure("format_changed", "Viberank changed how its profile page is built, so its history could not be read. Nothing was imported.");
  }

  const warnings: string[] = [];
  const days = readDays(dailyHolder.daily, warnings);
  if (days.length === 0) {
    return importFailure("no_history", "That Viberank profile lists no usage days yet, so there is nothing to import.");
  }

  const statedUsd = isAmount(header?.totalCost) ? header.totalCost : null;
  const listedUsd = days.reduce((sum, day) => sum + day.usd, 0);
  // The page's own total and its daily list should agree. When they do not, the person is told;
  // the daily list is what gets imported, because it is the part that carries dates.
  if (statedUsd !== null && Math.abs(statedUsd - listedUsd) > Math.max(1, statedUsd * 0.01)) {
    warnings.push("The profile's total and its daily list differ. The daily list is what is imported.");
  }

  return {
    ok: true,
    warnings,
    history: {
      source: "viberank",
      ref: statedHandle ?? (handle && HANDLE.test(handle) ? handle : null),
      days,
      firstDay: days[0].date,
      lastDay: days[days.length - 1].date,
      totals: {
        usd: statedUsd,
        tokens: isAmount(header?.totalTokens) ? Math.round(header.totalTokens) : null,
        rank: isAmount(header?.rank) && header.rank >= 1 ? Math.round(header.rank) : null,
      },
    },
  };
}
