import { createConsoleTelemetry } from "../../../core/src/telemetry";
import { supabaseServer, supabaseUsageReader } from "./supabase";
import { storeFunctionMissing } from "./store-missing";
import type {
  CategoryRank,
  LeaderboardCategory,
  LeaderboardFilters,
  LeaderboardRow,
  LeaderboardSort,
} from "./leaderboard-contract";

const telemetry = createConsoleTelemetry();
const MAX_BATCH_ROWS = 10_000;
const CATEGORY_ORDER = ["coding", "image", "video", "music", "audio", "llm", "3d", "other"] as const;
const CATEGORY_SET = new Set<string>(CATEGORY_ORDER);

type ConcreteCategory = CategoryRank["category"];

interface QueryError {
  message: string;
  code?: string;
}

interface IdentityRecord {
  id?: unknown;
  canonical_handle?: unknown;
  display_name?: unknown;
  country?: unknown;
}

interface SubmissionRecord {
  id?: unknown;
  identity_id?: unknown;
  handle?: unknown;
  created_at?: unknown;
  vibetracker_submission_provider_daily?: unknown;
  vibetracker_submission_provider_models?: unknown;
  vibetracker_submission_daily_usage?: unknown;
}

interface CategoryTotals {
  usd: number;
  ops: number;
}

// One viber's newest upload, reduced to what the boards need. Plain data only (no Map or Set),
// so a list of these can be cached and handed between requests.
export interface LatestEntry {
  handle: string;
  displayName: string | null;
  country: string | null;
  attested: boolean;
  allTotals: CategoryTotals;
  categoryTotals: Partial<Record<ConcreteCategory, CategoryTotals>>;
  topCategory: ConcreteCategory | null;
  activeDays: number;
  allModelCount: number;
  modelCounts: Partial<Record<ConcreteCategory, number>>;
}

// What the public board may show, per handle (lower case), as the visibility store answers it.
//   costPublic: the owner shares cost with everyone. Cost is opt-in: a handle outside this set
//               never has a dollar amount on a board, the ticker or a rank card.
//   unlisted:   the owner hides the rank or the whole profile. The handle is on no public board,
//               is not counted by the ticker and takes no rank from anyone else.
// A handle in neither set has the defaults: cost hidden, listed.
export interface BoardVisibility {
  costPublic: ReadonlySet<string>;
  unlisted: ReadonlySet<string>;
}
export const BOARD_DEFAULTS: BoardVisibility = { costPublic: new Set<string>(), unlisted: new Set<string>() };

function records(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row))
    : [];
}

function number(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeHandle(value: unknown): string {
  return text(value)?.toLowerCase() ?? "";
}

function category(value: unknown): ConcreteCategory {
  const candidate = normalizeHandle(value);
  return CATEGORY_SET.has(candidate) ? candidate as ConcreteCategory : "other";
}

function country(value: unknown): string | null {
  return typeof value === "string" && /^[a-z]{2}$/.test(value) ? value : null;
}

function queryFailure(area: string, error: QueryError): Error {
  const failure = new Error(`${area}: ${error.message}`, { cause: error });
  telemetry.captureError(failure, {
    area: "web.leaderboard-data.query",
    severity: "error",
    operation: area,
    code: error.code ?? "unknown",
  });
  return failure;
}

// Asks the visibility store what the public board may show. Contract (migration owned by C0X):
//
//   vibetracker_board_visibility() returns table(handle text, cost_public boolean, listed boolean)
//     cost_public = the effective audience of cost_value is "everyone"
//     listed      = the effective audience of leaderboard_rank is "everyone"
//     (effective = capped by profile_public). Rows at the default may be left out.
//
// While the store is not installed nobody has saved a choice, so the defaults apply. A store that
// is installed and fails is an error: the caller shows no board rather than guess who is hidden.
export async function fetchBoardVisibility(): Promise<BoardVisibility> {
  const { data, error } = await supabaseServer().rpc("vibetracker_board_visibility");
  if (error) {
    if (!storeFunctionMissing(error)) throw queryFailure("leaderboard visibility", error);
    telemetry.addBreadcrumb("leaderboard.visibility.defaults", {
      area: "web.leaderboard-data.visibility",
      code: error.code ?? "unknown",
      message: error.message,
    }, "info");
    return BOARD_DEFAULTS;
  }
  if (!Array.isArray(data)) {
    throw queryFailure("leaderboard visibility", { message: "the store returned an unreadable answer", code: "bad_shape" });
  }
  const costPublic = new Set<string>();
  const unlisted = new Set<string>();
  for (const row of records(data)) {
    const handle = normalizeHandle(row.handle);
    if (!handle) continue;
    // Read strictly: only an explicit true shares cost or lists a handle, so a bad row hides more.
    if (row.cost_public === true) costPublic.add(handle);
    if (row.listed !== true) unlisted.add(handle);
  }
  return { costPublic, unlisted };
}

export async function fetchLatestEntries(): Promise<LatestEntry[]> {
  // Usage rows come through the server-only reader; the identity view is public and stays anon.
  const sb = supabaseServer();
  const [submissionResult, identityResult] = await Promise.all([
    supabaseUsageReader().from("vibetracker_submissions")
      .select(`
        id,identity_id,handle,created_at,
        vibetracker_submission_provider_daily(category,day,ops,credits,usd),
        vibetracker_submission_provider_models(category,model),
        vibetracker_submission_daily_usage(day,ops,credits,usd)
      `)
      .order("created_at", { ascending: false })
      .limit(MAX_BATCH_ROWS),
    sb.from("vibetracker_public_identities")
      .select("id,canonical_handle,display_name,country")
      .limit(MAX_BATCH_ROWS),
  ]);

  if (submissionResult.error) throw queryFailure("leaderboard.submissions", submissionResult.error);
  if (identityResult.error) throw queryFailure("leaderboard.identities", identityResult.error);

  const identities = new Map<string, IdentityRecord>();
  for (const identity of (identityResult.data ?? []) as IdentityRecord[]) {
    const id = text(identity.id);
    if (id) identities.set(id, identity);
  }

  // Server ordering makes the first row for an immutable identity or legacy handle its newest.
  // The local sort keeps mocked clients and non-order-preserving adapters deterministic too.
  const ordered = ((submissionResult.data ?? []) as SubmissionRecord[]).slice().sort((a, b) => {
    const aTime = Date.parse(text(a.created_at) ?? "") || 0;
    const bTime = Date.parse(text(b.created_at) ?? "") || 0;
    return bTime - aTime;
  });
  const latest = new Map<string, SubmissionRecord>();
  for (const submission of ordered) {
    const identityId = text(submission.identity_id);
    const legacyHandle = normalizeHandle(submission.handle);
    const key = identityId ? `identity:${identityId}` : legacyHandle ? `handle:${legacyHandle}` : "";
    if (key && !latest.has(key)) latest.set(key, submission);
  }

  const identityHandles = new Set<string>();
  for (const submission of latest.values()) {
    const identityId = text(submission.identity_id);
    const resolvedHandle = identityId ? normalizeHandle(identities.get(identityId)?.canonical_handle) : "";
    if (resolvedHandle) identityHandles.add(resolvedHandle);
  }

  return [...latest.values()].flatMap((submission): LatestEntry[] => {
    const identityId = text(submission.identity_id);
    const identity = identityId ? identities.get(identityId) : undefined;
    const handle = text(identity?.canonical_handle) ?? text(submission.handle);
    if (!handle) return [];
    if (!identityId && identityHandles.has(normalizeHandle(handle))) return [];

    const providerDaily = records(submission.vibetracker_submission_provider_daily);
    const allTotals = providerDaily.reduce<CategoryTotals>(
      (sum, row) => ({ usd: sum.usd + number(row.usd), ops: sum.ops + number(row.ops) }),
      { usd: 0, ops: 0 },
    );

    const categoryTotals: Partial<Record<ConcreteCategory, CategoryTotals>> = {};
    for (const row of providerDaily) {
      const id = category(row.category);
      const current = categoryTotals[id] ?? { usd: 0, ops: 0 };
      current.usd += number(row.usd);
      current.ops += number(row.ops);
      categoryTotals[id] = current;
    }
    // The discipline a viber does most, by operations. It was ranked by spend; with cost opt-in
    // the label must not be derived from an amount the owner has not shared.
    const topCategory = (Object.entries(categoryTotals) as Array<[ConcreteCategory, CategoryTotals]>)
      .sort(([aCategory, a], [bCategory, b]) => b.ops - a.ops || aCategory.localeCompare(bCategory))[0]?.[0] ?? null;

    const activeDays = new Set(
      records(submission.vibetracker_submission_daily_usage)
        .filter((row) => number(row.ops) > 0 || number(row.usd) > 0 || number(row.credits) > 0)
        .map((row) => text(row.day))
        .filter((day): day is string => Boolean(day)),
    ).size;

    const allModels = new Set<string>();
    const modelsByCategory = new Map<ConcreteCategory, Set<string>>();
    for (const row of records(submission.vibetracker_submission_provider_models)) {
      const model = text(row.model);
      if (!model) continue;
      const id = category(row.category);
      allModels.add(model);
      const models = modelsByCategory.get(id) ?? new Set<string>();
      models.add(model);
      modelsByCategory.set(id, models);
    }
    const modelCounts: Partial<Record<ConcreteCategory, number>> = {};
    for (const [id, models] of modelsByCategory) modelCounts[id] = models.size;

    return [{
      handle,
      displayName: text(identity?.display_name),
      country: country(identity?.country),
      attested: Boolean(identityId),
      allTotals,
      categoryTotals,
      topCategory,
      activeDays,
      allModelCount: allModels.size,
      modelCounts,
    }];
  });
}

function rowFor(entry: LatestEntry, selected: LeaderboardCategory, costPublic: ReadonlySet<string>): LeaderboardRow {
  // The all board sums provider-daily rows across categories so its totals equal the category parts.
  const totals = selected === "all"
    ? entry.allTotals
    : entry.categoryTotals[selected] ?? { usd: 0, ops: 0 };
  const modelCount = selected === "all"
    ? entry.allModelCount
    : entry.modelCounts[selected] ?? 0;
  const costHidden = !costPublic.has(normalizeHandle(entry.handle));
  return {
    rank: 0,
    handle: entry.handle,
    displayName: entry.displayName,
    country: entry.country,
    // An amount the owner has not shared is never placed on a row, so it cannot be rendered,
    // sorted on or serialized by anything downstream.
    totalUsd: costHidden ? 0 : totals.usd,
    costHidden,
    totalOps: totals.ops,
    topCategory: entry.topCategory,
    activeDays: entry.activeDays,
    modelCount,
    attested: entry.attested,
  };
}

// Sorting by spend ranks the vibers who share cost; everyone else follows in order of operations,
// because their amount reads as zero here. Sorting by operations treats everyone alike.
// An unlisted handle is left out before ranking, so it takes no position from anyone. `keep`
// names one handle that is counted anyway: the viber whose own placement is being worked out.
function rankedRows(
  entries: readonly LatestEntry[],
  selected: LeaderboardCategory,
  sort: LeaderboardSort,
  visibility: BoardVisibility,
  keep = "",
): LeaderboardRow[] {
  const metric = sort === "ops" ? "totalOps" : "totalUsd";
  const alternate = sort === "ops" ? "totalUsd" : "totalOps";
  return entries
    .filter((entry) => {
      const handle = normalizeHandle(entry.handle);
      return !visibility.unlisted.has(handle) || handle === keep;
    })
    .map((entry) => rowFor(entry, selected, visibility.costPublic))
    .filter((row) => selected === "all" || row.totalOps > 0 || row.totalUsd > 0)
    .sort((a, b) => b[metric] - a[metric] || b[alternate] - a[alternate] || a.handle.localeCompare(b.handle))
    .map((row, index) => ({ ...row, rank: index + 1 }));
}

// ---- pure composers: the same answers from an already loaded list ---------------------------

export function leaderboardFrom(entries: readonly LatestEntry[], filters: LeaderboardFilters, visibility: BoardVisibility): LeaderboardRow[] {
  const limit = filters.limit === undefined
    ? 100
    : Number.isFinite(filters.limit) ? Math.max(0, Math.floor(filters.limit)) : 100;
  return rankedRows(entries, filters.category, filters.sort, visibility).slice(0, limit);
}

// A placement is the viber's position on the board every visitor sees by default: operations.
// The profile asks for placements only on behalf of a viewer who may see the rank (the owner, or
// a friend the owner allowed), so the viber's own row is counted even when they are unlisted.
export function categoryRanksFrom(entries: readonly LatestEntry[], handle: string, visibility: BoardVisibility): CategoryRank[] {
  const wanted = normalizeHandle(handle);
  if (!wanted) return [];

  return CATEGORY_ORDER.flatMap((selected): CategoryRank[] => {
    const board = rankedRows(entries, selected, "ops", visibility, wanted);
    const placement = board.find((row) => normalizeHandle(row.handle) === wanted && row.totalOps > 0);
    return placement ? [{
      category: selected,
      rank: placement.rank,
      of: board.length,
      usd: placement.totalUsd,
      ops: placement.totalOps,
    }] : [];
  });
}

// Position on the all-disciplines board by operations, or null when the handle has no upload.
// Counted like a placement: the viber's own row is kept, and whether a viewer may see the number
// is decided where the profile is redacted (section leaderboard_rank).
export function globalRankFrom(entries: readonly LatestEntry[], handle: string, visibility: BoardVisibility): number | null {
  const wanted = normalizeHandle(handle);
  if (!wanted) return null;
  const row = rankedRows(entries, "all", "ops", visibility, wanted)
    .find((candidate) => normalizeHandle(candidate.handle) === wanted && candidate.totalOps > 0);
  return row?.rank ?? null;
}

// ---- uncached loaders (the cached ones for pages live in leaderboard-cached.ts) -------------

export async function fetchLeaderboard(filters: LeaderboardFilters): Promise<LeaderboardRow[]> {
  const [entries, visibility] = await Promise.all([fetchLatestEntries(), fetchBoardVisibility()]);
  return leaderboardFrom(entries, filters, visibility);
}

export async function fetchCategoryRanks(handle: string): Promise<CategoryRank[]> {
  const [entries, visibility] = await Promise.all([fetchLatestEntries(), fetchBoardVisibility()]);
  return categoryRanksFrom(entries, handle, visibility);
}
