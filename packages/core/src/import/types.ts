// Importing usage history a person already has somewhere else.
//
// One shape for every source. A parser takes text (a profile page, a JSON export, CLI output)
// and returns either this history or a failure that says what is wrong in plain words. Parsers
// are pure: no network, no files, no clock. Fetching the text is the caller's job (the web does
// it in a server route, the CLI does it itself), so the same code runs in both.
//
// What a history may contain is only what the source itself states. Nothing is spread over
// days, estimated or filled in: a day the source does not list is not in the history, and a
// number the source does not give stays null.

// A source is added here together with its parser and a captured fixture, never before.
export type ImportSourceId = "viberank" | "ccusage";

/** Spend on one model on one day, as the source states it. */
export interface ImportedModelCost {
  model: string;
  usd: number;
  /** Tokens on this model that day, when the source states them. */
  tokens?: number;
}

/** One day of the source's history. `usd` is the day's total; `models` may not add up to it. */
export interface ImportedDay {
  date: string; // YYYY-MM-DD
  usd: number;
  /** Tokens that day, when the source states them; null when it states none for the day. */
  tokens: number | null;
  models: ImportedModelCost[];
}

export interface ImportedHistory {
  source: ImportSourceId;
  /** The profile on the source this came from (a handle), when the source has one. */
  ref: string | null;
  days: ImportedDay[]; // sorted by date, one entry per date
  firstDay: string | null;
  lastDay: string | null;
  /** Lifetime figures the source states beside its daily list. Null = not stated. */
  totals: { usd: number | null; tokens: number | null; rank: number | null };
}

export type ImportFailureCode =
  | "empty_input"       // nothing was pasted or the file is empty
  | "not_this_source"   // readable, but not a page or export of this source
  | "profile_not_found" // the source says it has no such profile
  | "no_history"        // the profile exists and lists no day
  | "format_changed";   // looks like this source, and its data is not where it used to be

export interface ImportFailure {
  ok: false;
  code: ImportFailureCode;
  /** Plain words for the person who pasted the input. Safe to show as is. */
  message: string;
}

export interface ImportSuccess {
  ok: true;
  history: ImportedHistory;
  /** Things the person should know that did not stop the import. */
  warnings: string[];
}

export type ImportResult = ImportSuccess | ImportFailure;

export function importFailure(code: ImportFailureCode, message: string): ImportFailure {
  return { ok: false, code, message };
}

export const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day in YYYY-MM-DD. "2026-02-31" is not one. */
export function isIsoDay(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DAY.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** A finite amount of zero or more. Anything else (NaN, negative, text) is not an amount. */
export function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

// Limits that keep a hostile or broken input from turning into unbounded work or storage.
export const MAX_IMPORT_DAYS = 3660;        // ten years of days
export const MAX_MODELS_PER_DAY = 200;
export const MAX_MODEL_NAME = 96;
export const MAX_INPUT_CHARS = 8_000_000;   // a profile page is about 0.3 MB

/** A model name as it may be stored and shown: printable, trimmed, bounded. Empty = unusable. */
export function cleanModelName(value: unknown): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_MODEL_NAME);
}
