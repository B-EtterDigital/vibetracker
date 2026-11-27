import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { storeFunctionMissing } from "../store-missing.ts";

const leaderboardDataSource = readFileSync(
  new URL("../leaderboard-data.ts", import.meta.url),
  "utf8",
);

interface QueryResult {
  data: unknown;
  error: null | { message: string; code?: string };
}

function mockSupabaseReturning(results: Record<string, QueryResult>) {
  const calls: string[] = [];
  const client = {
    from(table: string) {
      calls.push(table);
      const builder = {
        select() { return builder; },
        order() { return builder; },
        limit() { return Promise.resolve(results[table] ?? { data: [], error: null }); },
      };
      return builder;
    },
    // The visibility store's answer for the board: who shares cost, who is listed. A database
    // without the visibility migration answers "function not found", which is today's state.
    rpc(name: string) {
      return Promise.resolve(results[`rpc:${name}`] ?? {
        data: null,
        error: { message: `Could not find the function public.${name}`, code: "PGRST202" },
      });
    },
  };
  return { client, calls };
}

type TelemetryStub = { captureError(error?: unknown): void; addBreadcrumb(event: string): void };
const QUIET: TelemetryStub = { captureError() {}, addBreadcrumb() {} };

// Which reader touched what, as "anon:<table>" or "usage:<table>". The usage tables hold every
// viber's totals and must be read with the server-only reader, never as anon.
const readerLog: string[] = [];
type MockClient = { from(table: string): unknown; rpc(name: string): unknown };
function tagged(client: MockClient, tag: string): MockClient {
  return {
    from(table: string) { readerLog.push(`${tag}:${table}`); return client.from(table); },
    rpc(name: string) { readerLog.push(`${tag}:rpc:${name}`); return client.rpc(name); },
  };
}

function loadLeaderboardData(supabaseServer: () => unknown, telemetry: TelemetryStub = QUIET) {
  const projectRequire = createRequire(import.meta.url);
  const ts = projectRequire("typescript");
  const source = ts.transpileModule(leaderboardDataSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const loaded = { exports: {} as Record<string, unknown> };
  const stubRequire = (id: string) => {
    if (id === "./supabase") {
      return {
        supabaseServer: () => tagged(supabaseServer() as MockClient, "anon"),
        supabaseUsageReader: () => tagged(supabaseServer() as MockClient, "usage"),
      };
    }
    if (id === "../../../core/src/telemetry") return { createConsoleTelemetry: () => telemetry };
    if (id === "./store-missing") return { storeFunctionMissing };
    throw new Error(`unexpected leaderboard-data import: ${id}`);
  };
  new Function("require", "exports", "module", source)(stubRequire, loaded.exports, loaded);
  return loaded.exports;
}

const identities = [
  { id: "identity-ada", canonical_handle: "ada", display_name: "Ada Lovelace", country: "ch" },
  { id: "identity-bob", canonical_handle: "bob", display_name: "Bob", country: "de" },
];

const submissions = [
  {
    id: "ada-old",
    identity_id: "identity-ada",
    handle: null,
    created_at: "2026-07-18T00:00:00.000Z",
    vibetracker_submission_providers: [{ ops: 999, usd: 999 }],
    vibetracker_submission_provider_daily: [{ category: "coding", day: "2026-07-18", ops: 999, credits: 0, usd: 999 }],
    vibetracker_submission_provider_models: [{ category: "coding", model: "old-model" }],
    vibetracker_submission_daily_usage: [{ day: "2026-07-18", ops: 999, credits: 0, usd: 999 }],
  },
  {
    id: "legacy-new",
    identity_id: null,
    handle: "LegacyViber",
    created_at: "2026-07-20T08:00:00.000Z",
    vibetracker_submission_providers: [{ ops: 70, usd: 60 }],
    vibetracker_submission_provider_daily: [
      { category: "image", day: "2026-07-20", ops: 70, credits: 0, usd: 60 },
      { category: null, day: "2026-07-19", ops: 2, credits: 0, usd: 5 },
    ],
    vibetracker_submission_provider_models: [{ category: "image", model: "legacy-image" }],
    vibetracker_submission_daily_usage: [{ day: "2026-07-20", ops: 70, credits: 0, usd: 60 }],
  },
  {
    id: "legacy-ada-collision",
    identity_id: null,
    handle: "ADA",
    created_at: "2026-07-20T11:00:00.000Z",
    vibetracker_submission_providers: [{ ops: 500, usd: 500 }],
    vibetracker_submission_provider_daily: [{ category: "coding", day: "2026-07-20", ops: 500, credits: 0, usd: 500 }],
    vibetracker_submission_provider_models: [{ category: "coding", model: "legacy-collision-model" }],
    vibetracker_submission_daily_usage: [{ day: "2026-07-20", ops: 500, credits: 0, usd: 500 }],
  },
  {
    id: "ada-new",
    identity_id: "identity-ada",
    handle: null,
    created_at: "2026-07-20T10:00:00.000Z",
    vibetracker_submission_providers: [{ ops: 1, usd: 34.2 }],
    vibetracker_submission_provider_daily: [
      { category: "coding", day: "2026-07-19", ops: 2, credits: 0, usd: 8 },
      { category: "coding", day: "2026-07-20", ops: 3, credits: 0, usd: 12 },
      { category: "image", day: "2026-07-20", ops: 10, credits: 0, usd: 244 },
      { category: "audio", day: "2026-07-20", ops: 0, credits: 0, usd: 1 },
    ],
    vibetracker_submission_provider_models: [
      { category: "coding", model: "code-model" },
      { category: "coding", model: "code-model" },
      { category: "image", model: "image-model" },
    ],
    vibetracker_submission_daily_usage: [
      { day: "2026-07-18", ops: 0, credits: 0, usd: 0 },
      { day: "2026-07-19", ops: 2, credits: 0, usd: 8 },
      { day: "2026-07-20", ops: 13, credits: 0, usd: 257 },
    ],
  },
  {
    id: "bob-new",
    identity_id: "identity-bob",
    handle: null,
    created_at: "2026-07-20T09:00:00.000Z",
    vibetracker_submission_providers: [{ ops: 50, usd: 90 }],
    vibetracker_submission_provider_daily: [
      { category: "coding", day: "2026-07-20", ops: 30, credits: 0, usd: 50 },
      { category: "image", day: "2026-07-20", ops: 20, credits: 0, usd: 40 },
    ],
    vibetracker_submission_provider_models: [{ category: "coding", model: "code-model" }],
    vibetracker_submission_daily_usage: [{ day: "2026-07-20", ops: 50, credits: 0, usd: 90 }],
  },
];

// board: the store's rows (handle, cost_public, listed). Omitted = the function does not exist.
type BoardRow = { handle: string; cost_public?: boolean; listed?: boolean };
const shares = (handle: string): BoardRow => ({ handle, cost_public: true, listed: true });
const EVERYONE_SHARES = ["ada", "bob", "legacyviber"].map(shares);
function runtime(board?: BoardRow[], telemetry: TelemetryStub = QUIET) {
  const mock = mockSupabaseReturning({
    vibetracker_submissions: { data: submissions, error: null },
    vibetracker_public_identities: { data: identities, error: null },
    ...(board ? { "rpc:vibetracker_board_visibility": { data: board, error: null } } : {}),
  });
  return { ...mock, exports: loadLeaderboardData(() => mock.client, telemetry) };
}
const visibility = (costPublic: string[] = [], unlisted: string[] = []) => ({ costPublic: new Set(costPublic), unlisted: new Set(unlisted) });

test("fetchLeaderboard uses latest aggregate rows, filters categories, changes sort, and passes country/legacy rows", async () => {
  const allRuntime = runtime(EVERYONE_SHARES);
  const fetchLeaderboard = allRuntime.exports.fetchLeaderboard as (filters: unknown) => Promise<Array<Record<string, unknown>>>;
  const all = await fetchLeaderboard({ category: "all", sort: "usd" });

  assert.deepEqual(all.map((row) => [row.rank, row.handle, row.totalUsd]), [
    [1, "ada", 265],
    [2, "bob", 90],
    [3, "LegacyViber", 65],
  ]);
  assert.equal(all[0]?.country, "ch");
  assert.equal(all[0]?.displayName, "Ada Lovelace");
  assert.equal(all[0]?.topCategory, "image");
  assert.equal(all[0]?.activeDays, 2);
  assert.equal(all[0]?.modelCount, 2);
  assert.equal(all[0]?.attested, true);
  assert.equal(all[2]?.country, null);
  assert.equal(all[2]?.attested, false);
  assert.deepEqual(allRuntime.calls, ["vibetracker_submissions", "vibetracker_public_identities"]);

  const categoryRuntime = runtime(EVERYONE_SHARES);
  const fetchCategoryBoard = categoryRuntime.exports.fetchLeaderboard as (filters: unknown) => Promise<Array<Record<string, unknown>>>;
  const codingByOps = await fetchCategoryBoard({ category: "coding", sort: "ops" });
  assert.deepEqual(codingByOps.map((row) => [row.rank, row.handle, row.totalOps, row.totalUsd]), [
    [1, "bob", 30, 50],
    [2, "ada", 5, 20],
  ]);
  assert.equal(codingByOps[1]?.modelCount, 1);
});

test("the all board ranks by provider-daily sums and stays consistent with its category parts", async () => {
  const testRuntime = runtime(EVERYONE_SHARES);
  const fetchLeaderboard = testRuntime.exports.fetchLeaderboard as (filters: unknown) => Promise<Array<Record<string, unknown>>>;
  const all = await fetchLeaderboard({ category: "all", sort: "usd" });
  const ada = all.find((row) => row.handle === "ada");
  const legacy = all.find((row) => row.handle === "LegacyViber");

  assert.equal(all[0]?.handle, "ada", "daily aggregate sum must outrank the lower provider total");
  assert.equal(ada?.totalUsd, 20 + 244 + 1);
  assert.equal(ada?.totalOps, 5 + 10);
  assert.equal(legacy?.totalUsd, 65, "legacy null-category rows remain part of the all-board sum");
});

test("an attested identity suppresses a legacy board entry with the same normalized handle", async () => {
  const testRuntime = runtime(EVERYONE_SHARES);
  const fetchLeaderboard = testRuntime.exports.fetchLeaderboard as (filters: unknown) => Promise<Array<Record<string, unknown>>>;
  const all = await fetchLeaderboard({ category: "all", sort: "usd" });
  const adaRows = all.filter((row) => String(row.handle).toLowerCase() === "ada");

  assert.equal(adaRows.length, 1);
  assert.equal(adaRows[0]?.attested, true);
  assert.equal(adaRows[0]?.totalUsd, 265);
});

// A placement is the position on the default board, which is ranked by operations since
// 2026-11-27 (it was spend). On image: LegacyViber 70 ops, bob 20, ada 10.
test("fetchCategoryRanks ranks only positive-op categories and reports each board size", async () => {
  const testRuntime = runtime(EVERYONE_SHARES);
  const fetchCategoryRanks = testRuntime.exports.fetchCategoryRanks as (handle: string) => Promise<Array<Record<string, unknown>>>;
  const placements = await fetchCategoryRanks("ADA");

  assert.deepEqual(placements, [
    { category: "coding", rank: 2, of: 2, usd: 20, ops: 5 },
    { category: "image", rank: 3, of: 3, usd: 244, ops: 10 },
  ]);
  assert.deepEqual(testRuntime.calls, ["vibetracker_submissions", "vibetracker_public_identities"]);
});

// ---- COST IS OPT-IN (2026-11-27) -----------------------------------------------------------------

test("without the visibility function nobody shares cost: no amount on any row, ranked by operations", async () => {
  const testRuntime = runtime();
  const fetchLeaderboard = testRuntime.exports.fetchLeaderboard as (filters: unknown) => Promise<Array<Record<string, unknown>>>;
  for (const sort of ["usd", "ops"]) {
    const all = await fetchLeaderboard({ category: "all", sort });
    assert.deepEqual(all.map((row) => [row.rank, row.handle, row.totalOps, row.totalUsd, row.costHidden]), [
      [1, "LegacyViber", 72, 0, true],
      [2, "bob", 50, 0, true],
      [3, "ada", 15, 0, true],
    ], `sort=${sort}`);
    assert.doesNotMatch(JSON.stringify(all), /265|244|"totalUsd":(?!0[,}])/, "no amount travels on a hidden row");
  }
  const fetchCategoryRanks = testRuntime.exports.fetchCategoryRanks as (handle: string) => Promise<Array<Record<string, unknown>>>;
  assert.deepEqual(await fetchCategoryRanks("ada"), [
    { category: "coding", rank: 2, of: 2, usd: 0, ops: 5 },
    { category: "image", rank: 3, of: 3, usd: 0, ops: 10 },
  ]);
});

test("only a viber who shares cost carries an amount; on the spend board they lead and the rest follow by operations", async () => {
  const testRuntime = runtime([shares("ADA")]);
  const fetchLeaderboard = testRuntime.exports.fetchLeaderboard as (filters: unknown) => Promise<Array<Record<string, unknown>>>;
  const bySpend = await fetchLeaderboard({ category: "all", sort: "usd" });
  assert.deepEqual(bySpend.map((row) => [row.rank, row.handle, row.totalUsd, row.costHidden]), [
    [1, "ada", 265, false],
    [2, "LegacyViber", 0, true],
    [3, "bob", 0, true],
  ]);
  const byOps = await fetchLeaderboard({ category: "all", sort: "ops" });
  assert.deepEqual(byOps.map((row) => [row.handle, row.totalUsd]), [["LegacyViber", 0], ["bob", 0], ["ada", 265]]);
});

test("the loaded list is plain data, so it can be cached, and the global rank is the operations rank", async () => {
  const testRuntime = runtime();
  const fetchLatestEntries = testRuntime.exports.fetchLatestEntries as () => Promise<unknown[]>;
  const globalRankFrom = testRuntime.exports.globalRankFrom as (entries: unknown[], handle: string, v: unknown) => number | null;
  const leaderboardFrom = testRuntime.exports.leaderboardFrom as (entries: unknown[], filters: unknown, v: unknown) => Array<Record<string, unknown>>;
  const entries = await fetchLatestEntries();
  const revived = JSON.parse(JSON.stringify(entries)) as unknown[];
  assert.deepEqual(revived, entries, "no Map or Set in the list");
  assert.equal(globalRankFrom(revived, "ADA", visibility()), 3);
  assert.equal(globalRankFrom(revived, "LegacyViber", visibility()), 1);
  assert.equal(globalRankFrom(revived, "nobody", visibility()), null);
  assert.deepEqual(
    leaderboardFrom(revived, { category: "image", sort: "ops" }, visibility(["bob"])).map((row) => [row.handle, row.totalUsd, row.modelCount]),
    [["LegacyViber", 0, 1], ["bob", 40, 0], ["ada", 0, 1]],
  );
});

test("a store that is installed and fails rejects the board; nothing is guessed and it is reported", async () => {
  const captured: unknown[] = [];
  const telemetry: TelemetryStub = { captureError(error) { captured.push(error); }, addBreadcrumb() {} };
  const mock = mockSupabaseReturning({
    vibetracker_submissions: { data: submissions, error: null },
    vibetracker_public_identities: { data: identities, error: null },
    "rpc:vibetracker_board_visibility": { data: null, error: { message: "canceling statement due to statement timeout", code: "57014" } },
  });
  const exports = loadLeaderboardData(() => mock.client, telemetry);
  const fetchLeaderboard = exports.fetchLeaderboard as (filters: unknown) => Promise<unknown>;
  const fetchCategoryRanks = exports.fetchCategoryRanks as (handle: string) => Promise<unknown>;
  await assert.rejects(fetchLeaderboard({ category: "all", sort: "ops" }), /leaderboard visibility: canceling statement/);
  await assert.rejects(fetchCategoryRanks("ada"), /leaderboard visibility/);
  assert.equal(captured.length, 2);

  // An answer that is not a list of rows is a failure too, not an empty list.
  const garbage = mockSupabaseReturning({
    vibetracker_submissions: { data: submissions, error: null },
    vibetracker_public_identities: { data: identities, error: null },
    "rpc:vibetracker_board_visibility": { data: { handle: "ada" }, error: null },
  });
  const garbageBoard = loadLeaderboardData(() => garbage.client).fetchLeaderboard as (filters: unknown) => Promise<unknown>;
  await assert.rejects(garbageBoard({ category: "all", sort: "ops" }), /unreadable answer/);
});

test("the store not being installed is the documented default, said as information, never an error", async () => {
  const events: string[] = [];
  const captured: unknown[] = [];
  const testRuntime = runtime(undefined, { captureError(error) { captured.push(error); }, addBreadcrumb(event) { events.push(event); } });
  const fetchBoardVisibility = testRuntime.exports.fetchBoardVisibility as () => Promise<{ costPublic: Set<string>; unlisted: Set<string> }>;
  const answer = await fetchBoardVisibility();
  assert.equal(answer.costPublic.size, 0);
  assert.equal(answer.unlisted.size, 0);
  assert.deepEqual(events, ["leaderboard.visibility.defaults"]);
  assert.equal(captured.length, 0);
  assert.equal(storeFunctionMissing({ code: "42883", message: "function public.x() does not exist" }), true);
  assert.equal(storeFunctionMissing({ message: "Could not find the function public.x in the schema cache" }), true);
  assert.equal(storeFunctionMissing({ code: "57014", message: "statement timeout" }), false);
  assert.equal(storeFunctionMissing({ code: "42501", message: "permission denied for function x" }), false);
});

// ---- UNLISTED (2026-11-27): hiding the rank or the whole profile takes a viber off the board ----

test("an unlisted viber is on no public board and takes no rank; the others close up", async () => {
  // LegacyViber leads on operations (72). Unlisted, bob and ada move to 1 and 2.
  const testRuntime = runtime([{ handle: "LegacyViber", cost_public: true, listed: false }, shares("bob")]);
  const fetchLeaderboard = testRuntime.exports.fetchLeaderboard as (filters: unknown) => Promise<Array<Record<string, unknown>>>;
  for (const sort of ["ops", "usd"]) {
    const all = await fetchLeaderboard({ category: "all", sort });
    assert.deepEqual(all.map((row) => [row.rank, row.handle]), [[1, "bob"], [2, "ada"]], `sort=${sort}`);
    assert.doesNotMatch(JSON.stringify(all), /legacyviber/i);
  }
  const image = await fetchLeaderboard({ category: "image", sort: "ops" });
  assert.deepEqual(image.map((row) => [row.rank, row.handle]), [[1, "bob"], [2, "ada"]]);

  // Another viber's placement no longer counts the unlisted one: ada was 3 of 3 on image.
  const fetchCategoryRanks = testRuntime.exports.fetchCategoryRanks as (handle: string) => Promise<Array<Record<string, unknown>>>;
  assert.deepEqual((await fetchCategoryRanks("ada")).map((rank) => [rank.category, rank.rank, rank.of]), [["coding", 2, 2], ["image", 2, 2]]);
  // The unlisted viber's own placement (asked for the owner or an allowed friend) counts them in.
  assert.deepEqual((await fetchCategoryRanks("LegacyViber")).map((rank) => [rank.category, rank.rank, rank.of]), [["image", 1, 3], ["other", 1, 1]]);

  const globalRankFrom = testRuntime.exports.globalRankFrom as (entries: unknown[], handle: string, v: unknown) => number | null;
  const entries = await (testRuntime.exports.fetchLatestEntries as () => Promise<unknown[]>)();
  assert.equal(globalRankFrom(entries, "legacyviber", visibility([], ["legacyviber"])), 1);
  assert.equal(globalRankFrom(entries, "bob", visibility([], ["legacyviber"])), 1);
  assert.equal(globalRankFrom(entries, "ada", visibility([], ["legacyviber"])), 2);
});

test("a store row is read strictly: only an explicit true shares cost or lists a handle", async () => {
  const testRuntime = runtime([
    { handle: "ada", cost_public: "yes" as unknown as boolean, listed: true },
    { handle: "bob", cost_public: true },
  ]);
  const fetchLeaderboard = testRuntime.exports.fetchLeaderboard as (filters: unknown) => Promise<Array<Record<string, unknown>>>;
  const all = await fetchLeaderboard({ category: "all", sort: "ops" });
  assert.deepEqual(all.map((row) => [row.handle, row.costHidden, row.totalUsd]), [["LegacyViber", true, 0], ["ada", true, 0]]);
});

test("usage rows are read with the server-only reader; the identity view and the visibility function as anon", async () => {
  readerLog.length = 0;
  const testRuntime = runtime(EVERYONE_SHARES);
  const fetchLeaderboard = testRuntime.exports.fetchLeaderboard as (filters: unknown) => Promise<unknown>;
  await fetchLeaderboard({ category: "all", sort: "ops" });
  assert.deepEqual([...readerLog].sort(), [
    "anon:rpc:vibetracker_board_visibility",
    "anon:vibetracker_public_identities",
    "usage:vibetracker_submissions",
  ]);
});
