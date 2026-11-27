// Code::Stats public JSON API importer (`https://codestats.net/api/users/<user>`).
//
// Documented public API schema (`https://codestats.net/api-docs`):
//   {
//     "user": "<username>",
//     "total_xp": 123456,
//     "new_xp": 500,
//     "dates": { "2026-03-01": 1200, "2026-03-02": 3400 },
//     "languages": { "TypeScript": { "xps": 50000, "new_xps": 200 } },
//     "machines": { "workstation": { "xps": 50000, "new_xps": 200 } }
//   }
//
// Code::Stats tracks coding XP, never API spend — so daily rows store real XP (`rawUnit: "xp"`,
// `unit: "credit"`, `quantity: 0`) and NEVER fabricate USD or operations.

import {
  MAX_IMPORT_DAYS,
  MAX_INPUT_CHARS,
  importFailure,
  isAmount,
  isIsoDay,
} from "../../../core/src/import/types.ts";
import type { ExternalImportRow, ExternalParseResult } from "./types.ts";

const CODESTATS_USER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/** Extract a safe Code::Stats username from a profile URL, API URL, `@user`, or bare username. */
export function codestatsHandleFrom(input: string): string | null {
  const text = (input ?? "").trim();
  if (!text || text.length > 300) return null;
  const url = /^https?:\/\/(?:www\.)?codestats\.net\/(?:api\/)?users\/([^/?#\s]+)\/?(?:[?#].*)?$/i.exec(text);
  const candidate = url ? url[1] : text.replace(/^@/, "");
  return CODESTATS_USER.test(candidate) ? candidate : null;
}

/** The single public API endpoint fetched for a Code::Stats user. */
export function codestatsProfileUrl(user: string): string {
  return `https://codestats.net/api/users/${encodeURIComponent(user)}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isCodeStatsHost(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:")
      && (parsed.hostname === "codestats.net" || parsed.hostname === "www.codestats.net");
  } catch {
    return false;
  }
}

export function parseCodeStatsProfile(input: string, fallbackUser?: string | null): ExternalParseResult {
  const text = input ?? "";
  if (!text.trim()) {
    return importFailure("empty_input", "Code::Stats response is empty.");
  }
  if (text.length > MAX_INPUT_CHARS) {
    return importFailure("not_this_source", "That payload is too large to be a Code::Stats profile.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return importFailure("not_this_source", `Not valid JSON from Code::Stats: ${msg}`);
  }

  const root = asRecord(parsed);
  if (!root) {
    return importFailure("not_this_source", "Expected a Code::Stats user JSON object.");
  }
  if (typeof root.error === "string" && /not found|does not exist/i.test(root.error)) {
    return importFailure(
      "profile_not_found",
      `Code::Stats has no public profile for ${fallbackUser ? `"${fallbackUser}"` : "that user"}.`,
    );
  }

  const datesObj = asRecord(root.dates);
  if (!datesObj || (typeof root.user !== "string" && !isAmount(root.total_xp))) {
    return importFailure(
      "not_this_source",
      "This JSON does not match the Code::Stats `/api/users/<user>` format (missing `dates` map and user/total_xp).",
    );
  }

  const warnings: string[] = [];
  const entries = Object.entries(datesObj);
  if (entries.length > MAX_IMPORT_DAYS) {
    warnings.push(`Only the most recent ${MAX_IMPORT_DAYS} days were read.`);
  }

  const rows: ExternalImportRow[] = [];
  let skipped = 0;
  // Sort chronologically first; if capped, keep the latest MAX_IMPORT_DAYS days.
  const validEntries: Array<[string, number]> = [];
  for (const [date, value] of entries) {
    if (!isIsoDay(date) || !isAmount(value)) {
      skipped += 1;
      continue;
    }
    if (value > 0) validEntries.push([date, Math.round(value)]);
  }
  validEntries.sort((a, b) => a[0].localeCompare(b[0]));
  const bounded = validEntries.length > MAX_IMPORT_DAYS
    ? validEntries.slice(validEntries.length - MAX_IMPORT_DAYS)
    : validEntries;

  for (const [date, xp] of bounded) {
    rows.push({ date, category: "coding", model: "(daily xp)", xp });
  }

  if (skipped > 0) {
    warnings.push(`${skipped} ${skipped === 1 ? "entry was" : "entries were"} unreadable and left out.`);
  }
  if (rows.length === 0) {
    return importFailure("no_history", "Code::Stats profile lists no days with XP yet, so nothing was imported.");
  }

  const user = typeof root.user === "string" && CODESTATS_USER.test(root.user)
    ? root.user
    : (fallbackUser && CODESTATS_USER.test(fallbackUser) ? fallbackUser : null);

  return {
    ok: true,
    history: {
      source: "codestats",
      ref: user,
      metricKind: "xp",
      rows,
      firstDay: rows[0].date,
      lastDay: rows[rows.length - 1].date,
      warnings,
    },
  };
}

export interface FetchCodeStatsOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function fetchCodeStatsProfile(
  userOrUrl: string,
  opts: FetchCodeStatsOptions = {},
): Promise<ExternalParseResult> {
  const user = codestatsHandleFrom(userOrUrl);
  if (!user) {
    return importFailure(
      "not_this_source",
      `Invalid Code::Stats user "${userOrUrl}". Pass a username (e.g. alice) or https://codestats.net/users/<user>.`,
    );
  }
  const url = codestatsProfileUrl(user);
  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 20_000;

  let res: Response;
  try {
    res = await fetchFn(url, {
      headers: {
        "user-agent": "vibetracker (usage import)",
        accept: "application/json",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return importFailure("format_changed", `Could not reach ${url}: ${msg}`);
  }

  if (res.url && !isCodeStatsHost(res.url)) {
    return importFailure(
      "not_this_source",
      `Code::Stats redirected off-site (${res.url}); refusing to read it. Nothing was imported.`,
    );
  }
  if (res.status === 404) {
    return importFailure(
      "profile_not_found",
      `Code::Stats has no public profile for "${user}".`,
    );
  }
  if (!res.ok) {
    return importFailure(
      "format_changed",
      `Code::Stats returned HTTP ${res.status} for ${url}. Nothing was imported.`,
    );
  }

  let body: string;
  try {
    body = await res.text();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return importFailure("format_changed", `Failed reading Code::Stats response: ${msg}`);
  }

  return parseCodeStatsProfile(body, user);
}
