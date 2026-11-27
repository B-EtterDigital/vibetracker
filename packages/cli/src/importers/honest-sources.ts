// Honest importers for `clauderank` and `vibecodingstats`.
//
// Policy: parse ONLY genuine, structured per-day usage payloads (direct JSON, Next.js
// `__NEXT_DATA__`, or Next.js flight chunks containing a daily array with real ISO dates and
// numeric USD totals). If a public page has no parseable per-day payload (SPA shell, auth wall,
// aggregate-only leaderboard, or changed markup), return a clear, honest typed failure — NEVER
// guess, spread, or fabricate daily usage.

import { NO_MODEL_DETAIL, OTHER_MODELS } from "../../../core/src/import/records.ts";
import {
  MAX_IMPORT_DAYS,
  MAX_INPUT_CHARS,
  MAX_MODELS_PER_DAY,
  cleanModelName,
  importFailure,
  isAmount,
  isIsoDay,
} from "../../../core/src/import/types.ts";
import type { ExternalImportRow, ExternalParseResult } from "./types.ts";

export type HonestRemoteSourceId = "clauderank" | "vibecodingstats";

interface HonestSourceSpec {
  readonly id: HonestRemoteSourceId;
  readonly label: string;
  readonly hosts: readonly string[];
  readonly canonicalOrigin: string;
}

const SOURCE_SPECS: Readonly<Record<HonestRemoteSourceId, HonestSourceSpec>> = {
  clauderank: {
    id: "clauderank",
    label: "ClaudeRank",
    hosts: ["clauderank.com", "www.clauderank.com"],
    canonicalOrigin: "https://clauderank.com",
  },
  vibecodingstats: {
    id: "vibecodingstats",
    label: "VibeCodingStats",
    hosts: ["vibecodingstats.com", "www.vibecodingstats.com"],
    canonicalOrigin: "https://vibecodingstats.com",
  },
};

const HANDLE = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,62}[A-Za-z0-9])?$/;
const FLIGHT_CHUNK = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
const NEXT_DATA = /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isoDayFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const candidate = value.trim().slice(0, 10);
  return isIsoDay(candidate) ? candidate : null;
}

function readCost(obj: Record<string, unknown>): number | null {
  for (const key of ["total", "cost", "usd", "totalCost", "total_cost", "spend", "amountUsd"]) {
    if (isAmount(obj[key])) return obj[key];
  }
  return null;
}

function extractFlightText(html: string): string {
  let out = "";
  for (const match of html.matchAll(FLIGHT_CHUNK)) {
    try {
      out += JSON.parse(match[1]) as string;
    } catch {
      continue;
    }
  }
  return out;
}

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
          return null;
        }
      }
    }
  }
  return null;
}

function findDailyArrayDeep(value: unknown, depth = 0): unknown[] | null {
  if (depth > 8 || !value) return null;
  if (Array.isArray(value)) {
    if (value.length > 0) {
      const sample = asRecord(value[0]);
      if (sample && isoDayFrom(sample.date ?? sample.day ?? sample.period) && readCost(sample) !== null) {
        return value;
      }
    }
    return null;
  }
  const obj = asRecord(value);
  if (!obj) return null;
  for (const key of ["daily", "days", "dailyUsage", "daily_usage", "history", "entries"]) {
    if (Array.isArray(obj[key])) {
      const found = findDailyArrayDeep(obj[key], depth + 1);
      if (found) return found;
    }
  }
  for (const child of Object.values(obj)) {
    if (child && typeof child === "object") {
      const found = findDailyArrayDeep(child, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function tryParseJson(raw: string): unknown | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function extractDailyPayload(text: string): unknown[] | null {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return findDailyArrayDeep(tryParseJson(trimmed));
  }
  const nextData = NEXT_DATA.exec(text);
  if (nextData?.[1]) {
    const found = findDailyArrayDeep(tryParseJson(nextData[1]));
    if (found) return found;
  }
  const flight = extractFlightText(text);
  if (flight) {
    for (const marker of ['"daily":[', '"dailyUsage":[', '"days":[', '"history":[']) {
      const idx = flight.indexOf(marker);
      if (idx >= 0) {
        const found = findDailyArrayDeep(enclosingObject(flight, idx));
        if (found) return found;
      }
    }
  }
  return null;
}

/** Resolve a safe URL on the source's official host, or null if invalid/off-host. */
export function resolveHonestSourceTarget(
  source: HonestRemoteSourceId,
  input: string,
): { url: string; ref: string } | null {
  const spec = SOURCE_SPECS[source];
  const text = (input ?? "").trim();
  if (!text || text.length > 300) return null;
  if (/^https?:\/\//i.test(text)) {
    try {
      const parsed = new URL(text);
      if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !spec.hosts.includes(parsed.hostname.toLowerCase())) {
        return null;
      }
      const slug = parsed.pathname.split("/").filter(Boolean).at(-1) ?? parsed.hostname;
      return { url: parsed.toString(), ref: slug.slice(0, 64) };
    } catch {
      return null;
    }
  }
  const handle = text.replace(/^@/, "");
  if (!HANDLE.test(handle)) return null;
  return {
    url: `${spec.canonicalOrigin}/profile/${encodeURIComponent(handle)}`,
    ref: handle,
  };
}

export function parseHonestSourcePayload(
  source: HonestRemoteSourceId,
  input: string,
  ref?: string | null,
): ExternalParseResult {
  const spec = SOURCE_SPECS[source];
  const text = input ?? "";
  if (!text.trim()) {
    return importFailure("empty_input", `${spec.label} input is empty. Nothing was imported.`);
  }
  if (text.length > MAX_INPUT_CHARS) {
    return importFailure("not_this_source", `That payload is too large to be a ${spec.label} profile.`);
  }

  const trimmed = text.trimStart();
  const isJson = trimmed.startsWith("{") || trimmed.startsWith("[");
  const looksLikeSource = isJson || new RegExp(source.replace(/[^a-z]/g, ""), "i").test(text)
    || spec.hosts.some((h) => text.toLowerCase().includes(h));

  const daily = extractDailyPayload(text);
  if (!daily) {
    if (!looksLikeSource) {
      return importFailure(
        "not_this_source",
        `This does not look like a ${spec.label} profile or daily JSON export. Nothing was imported.`,
      );
    }
    if (/profile[\s_-]*not[\s_-]*found|user not found|404/i.test(text)) {
      return importFailure(
        "profile_not_found",
        `${spec.label} has no public profile for ${ref ? `"${ref}"` : "that handle"}.`,
      );
    }
    return importFailure(
      "format_changed",
      `${spec.label} does not expose a parseable public per-day JSON/HTML usage payload on this page. Export daily JSON or CSV and import with \`--from json\` or \`--from csv\` instead. Nothing was imported.`,
    );
  }

  const warnings: string[] = [];
  if (daily.length > MAX_IMPORT_DAYS) {
    warnings.push(`Only the first ${MAX_IMPORT_DAYS} days were read.`);
  }

  const byDate = new Map<string, ExternalImportRow[]>();
  let skipped = 0;

  for (const item of daily.slice(0, MAX_IMPORT_DAYS)) {
    const obj = asRecord(item);
    const date = obj ? isoDayFrom(obj.date ?? obj.day ?? obj.period) : null;
    const dayUsd = obj ? readCost(obj) : null;
    if (!obj || !date || dayUsd === null) {
      skipped += 1;
      continue;
    }
    if (dayUsd === 0) continue;
    if (byDate.has(date)) {
      skipped += 1;
      continue;
    }

    const split = asRecord(obj.byModel);
    const parts: Array<{ model: string; usd: number }> = [];
    if (split) {
      for (const [name, value] of Object.entries(split).slice(0, MAX_MODELS_PER_DAY)) {
        const model = cleanModelName(name);
        if (model && isAmount(value) && value > 0) parts.push({ model, usd: value });
      }
    }
    parts.sort((a, b) => b.usd - a.usd || a.model.localeCompare(b.model));

    if (parts.length === 0) {
      const model = cleanModelName(obj.model ?? obj.modelName) || NO_MODEL_DETAIL;
      byDate.set(date, [{ date, category: "coding", model, usd: dayUsd }]);
    } else {
      const listedSum = parts.reduce((sum, p) => sum + p.usd, 0);
      if (listedSum > dayUsd + 0.005) {
        const scale = dayUsd / listedSum;
        byDate.set(date, parts.map((p) => ({ date, category: "coding", model: p.model, usd: p.usd * scale })));
      } else {
        const rows: ExternalImportRow[] = parts.map((p) => ({ date, category: "coding", model: p.model, usd: p.usd }));
        const rest = dayUsd - listedSum;
        if (rest > 0.005) rows.push({ date, category: "coding", model: OTHER_MODELS, usd: rest });
        byDate.set(date, rows);
      }
    }
  }

  if (skipped > 0) {
    warnings.push(`${skipped} ${skipped === 1 ? "entry was" : "entries were"} unreadable or duplicate and left out.`);
  }
  const dates = [...byDate.keys()].sort();
  if (dates.length === 0) {
    return importFailure("no_history", `${spec.label} profile lists no days with positive spend, so nothing was imported.`);
  }

  return {
    ok: true,
    history: {
      source,
      ref: ref ?? null,
      metricKind: "usd",
      rows: dates.flatMap((d) => byDate.get(d)!),
      firstDay: dates[0],
      lastDay: dates[dates.length - 1],
      warnings,
    },
  };
}

export function parseClaudeRank(input: string, ref?: string | null): ExternalParseResult {
  return parseHonestSourcePayload("clauderank", input, ref);
}

export function parseVibeCodingStats(input: string, ref?: string | null): ExternalParseResult {
  return parseHonestSourcePayload("vibecodingstats", input, ref);
}

export interface FetchHonestSourceOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function fetchHonestSourceProfile(
  source: HonestRemoteSourceId,
  handleOrUrl: string,
  opts: FetchHonestSourceOptions = {},
): Promise<ExternalParseResult> {
  const spec = SOURCE_SPECS[source];
  const resolved = resolveHonestSourceTarget(source, handleOrUrl);
  if (!resolved) {
    return importFailure(
      "not_this_source",
      `Invalid ${spec.label} target "${handleOrUrl}". Pass a ${spec.canonicalOrigin} URL, handle, or \`--file <path>\`.`,
    );
  }
  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 20_000;

  let res: Response;
  try {
    res = await fetchFn(resolved.url, {
      headers: {
        "user-agent": "vibetracker (usage import)",
        accept: "text/html,application/json;q=0.9,*/*;q=0.5",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return importFailure(
      "format_changed",
      `Could not reach ${resolved.url}: ${msg}. If you have a daily export file, pass \`--file <path>\` or use \`--from json\` / \`--from csv\`.`,
    );
  }

  if (res.url) {
    try {
      const finalHost = new URL(res.url).hostname.toLowerCase();
      if (!spec.hosts.includes(finalHost)) {
        return importFailure(
          "not_this_source",
          `${spec.label} redirected off-site (${res.url}); refusing to read it. Nothing was imported.`,
        );
      }
    } catch {
      return importFailure("not_this_source", `${spec.label} returned an invalid redirect URL. Nothing was imported.`);
    }
  }
  if (res.status === 404) {
    return importFailure("profile_not_found", `${spec.label} returned 404 for "${resolved.ref}".`);
  }
  if (!res.ok) {
    return importFailure(
      "format_changed",
      `${spec.label} returned HTTP ${res.status} for ${resolved.url}. Nothing was imported.`,
    );
  }

  let body: string;
  try {
    body = await res.text();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return importFailure("format_changed", `Failed reading ${spec.label} response: ${msg}`);
  }

  return parseHonestSourcePayload(source, body, resolved.ref);
}
