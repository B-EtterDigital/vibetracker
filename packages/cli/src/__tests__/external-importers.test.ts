import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { aggregate } from "../../../core/src/aggregate.ts";
import { isImportRecord, isLegacyViberankSpread } from "../../../core/src/import/records.ts";
import { readRecords, writeRecords } from "../../../core/src/store/jsonl.ts";
import type { NormalizedRecord } from "../../../core/src/schema/record.ts";
import { applyImport, parseViberankProfile } from "../import-viberank.ts";
import {
  EXTERNAL_IMPORT_OPERATION,
  applyExternalImport,
  backupStoreBeforeImport,
  codestatsHandleFrom,
  codestatsProfileUrl,
  executeImportCommand,
  fetchCodeStatsProfile,
  fetchHonestSourceProfile,
  parseClaudeRank,
  parseCodeStatsProfile,
  parseGenericCsv,
  parseGenericJson,
  parseImportArgs,
  parseTokscaleExport,
  parseVibeCodingStats,
  parseWakaTimeExport,
  rebalanceAllImports,
} from "../importers/index.ts";
import { computeDashboardAnalytics } from "../render/metrics.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const CLI_BIN = join(REPO_ROOT, "bin", "vibetracker.mjs");
const VIBERANK_FIXTURE = fileURLToPath(
  new URL("../../../core/src/import/__tests__/fixtures/viberank-profile.html", import.meta.url),
);

function ownCoding(ts: string, usd: number, provider = "claude-code"): NormalizedRecord {
  return {
    ts,
    provider,
    category: "coding",
    operation: "message",
    model: "claude-opus-5",
    quantity: 1,
    unit: "token",
    rawAmount: 1000,
    rawUnit: "tokens",
    usdEst: usd,
    source: "log",
    confidence: "high",
    verified: false,
  };
}

function mockRes(body: string, init: { status?: number; url?: string } = {}): Response {
  const res = new Response(body, { status: init.status ?? 200 });
  if (init.url) Object.defineProperty(res, "url", { value: init.url, configurable: true });
  return res;
}

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "vt-importers-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "vt-importers-test-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- Tokscale ------------------------------------------------------------------------------

test("parseTokscaleExport parses real contributions graph and daily formats with zero op spoofing", () => {
  const graphJson = JSON.stringify({
    meta: { username: "dagga" },
    summary: { totalCost: 140, totalTokens: 5_000_000 },
    contributions: [
      {
        date: "2026-04-01",
        totals: { cost: 100, tokens: 3_000_000, messages: 42 },
        sources: [
          { source: "claude", modelId: "claude-opus-5", cost: 70 },
          { source: "codex", modelId: "gpt-5.6", cost: 20 },
        ],
      },
      { date: "2026-04-02", totals: { cost: 0, tokens: 0, messages: 0 }, sources: [] },
      {
        date: "2026-04-03",
        totals: { cost: 40, tokens: 2_000_000 },
        sources: [],
      },
    ],
  });

  const parsed = parseTokscaleExport(graphJson);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.history.source, "tokscale");
  assert.equal(parsed.history.ref, "dagga");
  assert.equal(parsed.history.firstDay, "2026-04-01");
  assert.equal(parsed.history.lastDay, "2026-04-03");
  assert.equal(parsed.history.rows.length, 4); // 2 models + 1 residual on 04-01, 1 no-detail on 04-03

  const applied = applyExternalImport([ownCoding("2026-04-01T10:00:00.000Z", 50)], parsed.history);
  assert.equal(applied.summary.statedUsd, 140);
  assert.equal(applied.summary.countedUsd, 90);
  assert.equal(applied.summary.overlapUsd, 50);
  assert.equal(applied.summary.rejected, 0);

  const imported = applied.records.filter((r) => r.provider === "tokscale");
  assert.equal(imported.length, 4);
  assert.ok(imported.every((r) =>
    r.operation === EXTERNAL_IMPORT_OPERATION
    && r.quantity === 0
    && r.verified === false
    && r.confidence === "low"
    && r.source === "feed_recon"
    && !isLegacyViberankSpread(r),
  ));

  // Verify daily format too
  const dailyParsed = parseTokscaleExport(JSON.stringify({
    daily: [{ date: "2026-04-05", totalCost: 25.5, byModel: { "gpt-5.6": 25.5 } }],
  }));
  assert.equal(dailyParsed.ok, true);
  if (dailyParsed.ok) {
    assert.equal(dailyParsed.history.rows.length, 1);
    assert.equal(dailyParsed.history.rows[0].usd, 25.5);
  }
});

// ---- WakaTime ------------------------------------------------------------------------------

test("parseWakaTimeExport supports Summaries API & Account Export without fabricating USD or ops", () => {
  const summaries = JSON.stringify({
    data: [
      {
        range: { date: "2026-05-01" },
        grand_total: { total_seconds: 7200 },
        languages: [
          { name: "TypeScript", total_seconds: 5400 },
          { name: "Rust", total_seconds: 1200 },
        ],
      },
      {
        range: { date: "2026-05-02" },
        grand_total: { total_seconds: 0 },
        languages: [],
      },
    ],
  });

  const parsed = parseWakaTimeExport(summaries, "summaries.json");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.history.metricKind, "seconds");
  assert.equal(parsed.history.rows.length, 3); // TypeScript, Rust, (other languages) 600s

  const applied = applyExternalImport([], parsed.history);
  assert.equal(applied.summary.totalSeconds, 7200);
  assert.equal(applied.summary.statedUsd, 0);
  assert.equal(applied.summary.countedUsd, 0);
  assert.ok(applied.records.every((r) =>
    r.provider === "wakatime"
    && r.unit === "second"
    && r.rawUnit === "seconds"
    && r.quantity === 0
    && r.usdEst === undefined
    && r.durationSeconds === undefined
    && r.verified === false,
  ));

  // Zero spoofed ops in both core aggregate and CLI dashboard analytics
  const agg = aggregate(applied.records, "provider");
  assert.equal(agg[0].ops, 0);
  assert.equal(agg[0].usd, undefined);

  const metrics = computeDashboardAnalytics(applied.records);
  assert.equal(metrics.totals.ops, 0);
  assert.equal(metrics.totals.spendUsd, 0);
  assert.equal(metrics.providers[0].keyStatus, "imported");
  assert.match(metrics.providers[0].primaryUnitSummary, /2h code/);

  // Account export shape (`days[]`)
  const dump = parseWakaTimeExport(JSON.stringify({
    user: { username: "dev42" },
    days: [{ date: "2026-05-04", grand_total: { total_seconds: 1800 } }],
  }));
  assert.equal(dump.ok, true);
  if (dump.ok) {
    assert.equal(dump.history.ref, "dev42");
    assert.equal(dump.history.rows[0].seconds, 1800);
  }
});

// ---- Code::Stats ---------------------------------------------------------------------------

test("Code::Stats handle validation, public JSON parser, and safe fetcher record XP with 0 ops & no USD", async () => {
  assert.equal(codestatsHandleFrom("alice_dev"), "alice_dev");
  assert.equal(codestatsHandleFrom("@alice_dev"), "alice_dev");
  assert.equal(codestatsHandleFrom("https://codestats.net/users/alice_dev"), "alice_dev");
  assert.equal(codestatsHandleFrom("https://codestats.net/api/users/alice_dev"), "alice_dev");
  assert.equal(codestatsHandleFrom("https://evil.example/api/users/alice"), null);
  assert.equal(codestatsProfileUrl("alice_dev"), "https://codestats.net/api/users/alice_dev");

  const payload = JSON.stringify({
    user: "alice_dev",
    total_xp: 5200,
    new_xp: 200,
    dates: {
      "2026-06-01": 1200,
      "2026-06-02": 4000,
      "2026-06-03": 0,
      "not-a-date": 999,
    },
    languages: { TypeScript: { xps: 5200, new_xps: 200 } },
  });

  const seenUrls: string[] = [];
  const fetched = await fetchCodeStatsProfile("https://codestats.net/users/alice_dev", {
    fetchImpl: (async (url) => {
      seenUrls.push(String(url));
      return mockRes(payload, { status: 200, url: String(url) });
    }) as typeof fetch,
  });
  assert.deepEqual(seenUrls, ["https://codestats.net/api/users/alice_dev"]);
  assert.equal(fetched.ok, true);
  if (!fetched.ok) return;
  assert.equal(fetched.history.ref, "alice_dev");
  assert.equal(fetched.history.rows.length, 2);
  assert.equal(fetched.history.warnings.length, 1);

  const applied = applyExternalImport([], fetched.history);
  assert.equal(applied.summary.totalXp, 5200);
  assert.ok(applied.records.every((r) =>
    r.provider === "codestats"
    && r.rawUnit === "xp"
    && r.quantity === 0
    && r.usdEst === undefined
    && r.verified === false,
  ));

  const agg = aggregate(applied.records, "provider");
  assert.equal(agg[0].ops, 0);
  assert.equal(agg[0].credits, 0);

  const metrics = computeDashboardAnalytics(applied.records);
  assert.equal(metrics.totals.ops, 0);
  assert.equal(metrics.totals.credits, 0);
  assert.equal(metrics.providers[0].primaryUnitSummary, "5.2K XP");

  // Off-site redirect & 404 safety
  const notFound = await fetchCodeStatsProfile("nobody", {
    fetchImpl: (async (url) => mockRes(JSON.stringify({ error: "User not found" }), { status: 404, url: String(url) })) as typeof fetch,
  });
  assert.equal(notFound.ok, false);
  if (!notFound.ok) assert.equal(notFound.code, "profile_not_found");

  const offSite = await fetchCodeStatsProfile("alice", {
    fetchImpl: (async () => mockRes("{}", { status: 200, url: "https://other.invalid/api" })) as typeof fetch,
  });
  assert.equal(offSite.ok, false);
  if (!offSite.ok) assert.equal(offSite.code, "not_this_source");

  const empty = parseCodeStatsProfile("{}");
  assert.equal(empty.ok, false);
});

// ---- Generic CSV & JSON --------------------------------------------------------------------

test("parseGenericCsv and parseGenericJson parse real exports, tag provenance, and never spoof ops", () => {
  const csv = [
    "\uFEFFdate,provider,model,category,cost_usd",
    "2026-07-01,anthropic,\"claude-opus-5\",coding,\"$12.50\"",
    "2026-07-01,anthropic,\"claude-opus-5\",coding,\"$7.50\"",
    "2026-07-02,fal,\"flux-pro\",image,3.25",
    "bad-date,openai,gpt-5,coding,10",
  ].join("\r\n");

  const csvRes = parseGenericCsv(csv, "july.csv");
  assert.equal(csvRes.ok, true);
  if (!csvRes.ok) return;
  assert.equal(csvRes.history.rows.length, 2);
  assert.equal(csvRes.history.warnings.length, 1);

  const csvApplied = applyExternalImport([ownCoding("2026-07-01T11:00:00.000Z", 5)], csvRes.history);
  // Coding day 07-01 had $20 stated, $5 covered locally -> $15 counted; image day 07-02 ($3.25) untouched
  assert.equal(csvApplied.summary.statedUsd, 23.25);
  assert.equal(csvApplied.summary.countedUsd, 18.25);
  assert.equal(csvApplied.summary.overlapUsd, 5);
  assert.ok(csvApplied.records.filter((r) => r.provider === "csv-import").every((r) => r.quantity === 0 && !r.verified));

  const jsonRes = parseGenericJson(JSON.stringify({
    daily: [
      { date: "2026-07-05", totalCost: 45, byModel: { "gpt-5.6": 30, "claude-opus-5": 15 } },
      { date: "2026-07-06", usd: 10, category: "audio", model: "eleven_v3" },
    ],
  }), "july.json");
  assert.equal(jsonRes.ok, true);
  if (!jsonRes.ok) return;
  const jsonApplied = applyExternalImport([], jsonRes.history);
  assert.equal(jsonApplied.summary.statedUsd, 55);
  assert.equal(jsonApplied.summary.countedUsd, 55);
  assert.ok(jsonApplied.records.every((r) => r.provider === "json-import" && r.quantity === 0 && !r.verified));

  const badCsv = parseGenericCsv("foo,bar\n1,2\n");
  assert.equal(badCsv.ok, false);
  if (!badCsv.ok) assert.equal(badCsv.code, "not_this_source");
});

// ---- Honest clauderank & vibecodingstats ---------------------------------------------------

test("clauderank and vibecodingstats parse structured daily payloads when present and fail honestly when absent", async () => {
  // 1. Structured __NEXT_DATA__ with real daily cost array -> succeeds cleanly
  const crHtml = `<!doctype html><html><head><title>ClaudeRank</title></head><body>` +
    `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps: { daily: [{ date: "2026-08-01", total: 42.5, byModel: { "claude-opus-5": 42.5 } }] } },
    })}</script></body></html>`;
  const crOk = parseClaudeRank(crHtml, "alice");
  assert.equal(crOk.ok, true);
  if (crOk.ok) {
    assert.equal(crOk.history.source, "clauderank");
    assert.equal(crOk.history.rows.length, 1);
    assert.equal(crOk.history.rows[0].usd, 42.5);
  }

  // 2. SPA HTML shell with NO per-day data -> honest format_changed error (never fabricates!)
  const spaHtml = `<!doctype html><html><head><title>VibeCodingStats</title></head><body><div id="root">Total spend: $9,999</div></body></html>`;
  const vcsFail = parseVibeCodingStats(spaHtml, "alice");
  assert.equal(vcsFail.ok, false);
  if (!vcsFail.ok) {
    assert.equal(vcsFail.code, "format_changed");
    assert.match(vcsFail.message, /does not expose a parseable public per-day/i);
  }

  // 3. Off-site host rejected before fetch
  const blocked = await fetchHonestSourceProfile("clauderank", "https://evil.example/profile/alice", {
    fetchImpl: (async () => {
      throw new Error("must not fetch off-site host");
    }) as typeof fetch,
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.code, "not_this_source");
});

// ---- Cross-source zero double-counting + rebalanceAllImports -------------------------------

test("Viberank + Tokscale + local logs never double-count in either order and rebalance dynamically", () => {
  const viberankParsed = parseViberankProfile(JSON.stringify({
    handle: "dagga",
    totalCost: 100,
    daily: [{ date: "2026-03-10", total: 100, byModel: { "claude-opus-5": 100 } }],
  }));
  const tokscaleParsed = parseTokscaleExport(JSON.stringify({
    daily: [{ date: "2026-03-10", cost: 80, byModel: { "claude-opus-5": 80 } }],
  }));
  assert.equal(viberankParsed.ok, true);
  assert.equal(tokscaleParsed.ok, true);
  if (!viberankParsed.ok || !tokscaleParsed.ok) return;

  const totalUsd = (recs: readonly NormalizedRecord[]) =>
    Math.round(recs.reduce((s, r) => s + (r.usdEst ?? 0), 0) * 10_000) / 10_000;

  // Order A: tokscale ($80) then viberank ($100) -> tokscale survives (not purged as legacy!) and grand total = $100
  const a1 = applyExternalImport([], tokscaleParsed.history);
  const a2 = applyImport(a1.records, viberankParsed.history);
  assert.equal(a2.records.filter((r) => r.provider === "tokscale").length, 1, "viberank must NOT delete tokscale rows");
  assert.equal(a2.records.filter((r) => r.provider === "viberank").length, 1);
  assert.equal(totalUsd(a2.records), 100);

  // Order B: viberank ($100) then tokscale ($80) -> grand total = $100
  const b1 = applyImport([], viberankParsed.history);
  const b2 = applyExternalImport(b1.records, tokscaleParsed.history);
  assert.equal(totalUsd(b2.records), 100);

  // Now local logs arrive with $40 on 2026-03-10 -> rebalanceAllImports keeps grand total at EXACTLY $100
  const withLocal40 = rebalanceAllImports([...a2.records, ownCoding("2026-03-10T09:00:00.000Z", 40)]);
  assert.ok(withLocal40.changed > 0);
  assert.equal(totalUsd(withLocal40.records), 100);
  assert.equal(rebalanceAllImports(withLocal40.records).changed, 0, "rebalance is idempotent");

  // Local logs grow to $130 -> both imports drop to $0 counted, grand total = $130 (pure local truth)
  const withLocal130 = rebalanceAllImports([...a2.records, ownCoding("2026-03-10T09:00:00.000Z", 130)]);
  assert.equal(totalUsd(withLocal130.records), 130);
  assert.equal(totalUsd(withLocal130.records.filter((r) => isImportRecord(r) || r.provider === "tokscale")), 0);
});

// ---- Store backup & executeImportCommand ---------------------------------------------------

test("backupStoreBeforeImport creates mode-0600 backup copy with collision handling", () => {
  withTempDir((dir) => {
    const store = join(dir, "records.jsonl");
    const absent = backupStoreBeforeImport(store);
    assert.equal(absent.existed, false);
    assert.equal(absent.backupPath, null);

    writeFileSync(store, '{"hello":"world"}\n');
    const fixedNow = new Date("2026-09-01T12:34:56.000Z");
    const first = backupStoreBeforeImport(store, fixedNow);
    const second = backupStoreBeforeImport(store, fixedNow);

    assert.equal(first.existed, true);
    assert.ok(first.backupPath && existsSync(first.backupPath));
    assert.ok(second.backupPath && existsSync(second.backupPath));
    assert.notEqual(first.backupPath, second.backupPath);
    assert.equal(readFileSync(first.backupPath, "utf8"), '{"hello":"world"}\n');
    assert.equal(statSync(first.backupPath).mode & 0o777, 0o600);
  });
});

test("parseImportArgs recognizes --from sources, positional viberank, and rejects unknown sources", () => {
  assert.equal(parseImportArgs(["import", "cc.json"]), null);
  const vr1 = parseImportArgs(["import", "--from", "viberank", "https://www.viberank.app/profile/alice", "--dry-run"]);
  assert.ok(vr1 && !("error" in vr1));
  if (vr1 && !("error" in vr1)) {
    assert.equal(vr1.source, "viberank");
    assert.equal(vr1.target, "https://www.viberank.app/profile/alice");
    assert.equal(vr1.dryRun, true);
  }
  const vr2 = parseImportArgs(["import", "viberank", "@alice"]);
  assert.ok(vr2 && !("error" in vr2) && vr2.source === "viberank" && vr2.target === "@alice");

  const bad = parseImportArgs(["import", "--from", "nonexistent", "file.json"]);
  assert.ok(bad && "error" in bad);
});

test("executeImportCommand supports --dry-run without modifying store", async () => {
  await withTempDirAsync(async (dir) => {
    const store = join(dir, "records.jsonl");
    const csvPath = join(dir, "spend.csv");
    writeFileSync(csvPath, "date,usd,model\n2026-09-01,19.50,gpt-5.6\n");
    const res = await executeImportCommand(
      { source: "csv", target: csvPath, dryRun: true, json: false },
      { storePath: store },
    );
    assert.equal(res.ok, true);
    assert.equal(existsSync(store), false);
    assert.match(res.lines.join("\n"), /dry-run/i);
  });
});

// ---- End-to-End CLI tests in isolated temp HOME --------------------------------------------

test("CLI E2E: vibetracker import --from (viberank, tokscale, wakatime, codestats, csv, json, ccusage, clauderank) in isolated HOME", () => {
  withTempDir((home) => {
    const storeDir = join(home, ".vibetracker");
    const storePath = join(storeDir, "records.jsonl");
    mkdirSync(storeDir, { recursive: true });

    const runCli = (args: string[]) =>
      spawnSync(process.execPath, [CLI_BIN, ...args], {
        env: { ...process.env, HOME: home, NO_COLOR: "1" },
        encoding: "utf8",
        timeout: 15_000,
      });

    // 1. Viberank via --from viberank --file <captured fixture>
    const rViberank = runCli(["import", "--from", "viberank", "sample-viber", "--file", VIBERANK_FIXTURE, "--json"]);
    assert.equal(rViberank.status, 0, rViberank.stderr);
    const vrJson = JSON.parse(rViberank.stdout);
    assert.equal(vrJson.ok, true);
    assert.equal(vrJson.summary.source, "viberank");
    assert.ok(vrJson.summary.days > 0);
    assert.ok(vrJson.summary.countedUsd > 0);

    // 2. Re-import via positional `import viberank` creates a backup file and replaces without stacking
    const rViberank2 = runCli(["import", "viberank", "sample-viber", "--file", VIBERANK_FIXTURE, "--json"]);
    assert.equal(rViberank2.status, 0, rViberank2.stderr);
    const vrJson2 = JSON.parse(rViberank2.stdout);
    assert.ok(vrJson2.backupPath && existsSync(vrJson2.backupPath), "backup must be created before mutating store");
    assert.equal(vrJson2.summary.removedPriorImport, vrJson.summary.records);

    // 3. Tokscale import on a date not covered by viberank + one overlapping date
    const firstVrDay = vrJson.summary.firstDay as string;
    const tokFile = join(home, "tokscale.json");
    writeFileSync(tokFile, JSON.stringify({
      daily: [
        { date: firstVrDay, cost: 5, byModel: { "claude-opus-5": 5 } },
        { date: "2024-01-15", cost: 33.33, byModel: { "claude-opus-5": 33.33 } },
      ],
    }));
    const rTok = runCli(["import", "--from", "tokscale", tokFile, "--json"]);
    assert.equal(rTok.status, 0, rTok.stderr);
    const tokJson = JSON.parse(rTok.stdout);
    assert.equal(tokJson.ok, true);
    assert.equal(tokJson.summary.statedUsd, 38.33);
    assert.ok(tokJson.summary.overlapUsd > 0, "overlapping day with viberank must be deducted");

    // 4. WakaTime + Code::Stats + CSV + JSON
    const wakaFile = join(home, "wakatime.json");
    writeFileSync(wakaFile, JSON.stringify({
      data: [{ range: { date: "2026-05-10" }, grand_total: { total_seconds: 3600 }, languages: [{ name: "TypeScript", total_seconds: 3600 }] }],
    }));
    const rWaka = runCli(["import", "--from", "wakatime", wakaFile, "--json"]);
    assert.equal(rWaka.status, 0, rWaka.stderr);
    assert.equal(JSON.parse(rWaka.stdout).summary.totalSeconds, 3600);

    const csFile = join(home, "codestats.json");
    writeFileSync(csFile, JSON.stringify({ user: "tester", total_xp: 2500, dates: { "2026-05-10": 2500 } }));
    const rCs = runCli(["import", "--from", "codestats", "--file", csFile, "--json"]);
    assert.equal(rCs.status, 0, rCs.stderr);
    assert.equal(JSON.parse(rCs.stdout).summary.totalXp, 2500);

    const csvFile = join(home, "other.csv");
    writeFileSync(csvFile, "date,usd,category,model\n2024-01-10,12.00,image,flux-pro\n");
    const rCsv = runCli(["import", "--from", "csv", csvFile, "--json"]);
    assert.equal(rCsv.status, 0, rCsv.stderr);
    assert.equal(JSON.parse(rCsv.stdout).summary.countedUsd, 12);

    const jsonFile = join(home, "other.json");
    writeFileSync(jsonFile, JSON.stringify([{ date: "2024-01-11", usd: 8.5, category: "audio", model: "eleven_v3" }]));
    const rJson = runCli(["import", "--from", "json", jsonFile, "--json"]);
    assert.equal(rJson.status, 0, rJson.stderr);
    assert.equal(JSON.parse(rJson.stdout).summary.countedUsd, 8.5);

    // 5. Honest failure for clauderank when HTML lacks daily payload (non-zero exit, store untouched)
    const beforeCount = readRecords(storePath).length;
    const spaFile = join(home, "clauderank-spa.html");
    writeFileSync(spaFile, "<html><title>ClaudeRank</title><body><div id='app'></div></body></html>");
    const rCr = runCli(["import", "--from", "clauderank", "--file", spaFile]);
    assert.equal(rCr.status, 1);
    assert.match(rCr.stderr, /does not expose a parseable public per-day/i);
    assert.equal(readRecords(storePath).length, beforeCount);

    // 6. Verify 0 spoofed ops across all external imports in `stats --json` BEFORE ccusage
    const rStatsBefore = runCli(["stats", "--json", "--no-color"]);
    assert.equal(rStatsBefore.status, 0, rStatsBefore.stderr);
    const statsBefore = JSON.parse(rStatsBefore.stdout);
    assert.equal(statsBefore.totals.ops, 0, "external imports must NEVER add ops");
    assert.equal(statsBefore.totals.credits, 0, "external imports must NEVER inflate credits");

    // 7. Reject monthly ccusage report with core's plain-words daily export hint
    const monthlyCc = join(home, "cc-monthly.json");
    writeFileSync(monthlyCc, JSON.stringify({ monthly: [{ month: "2024-01", totalCost: 33.33 }] }));
    const rCcBad = runCli(["import", "--from", "ccusage", monthlyCc]);
    assert.equal(rCcBad.status, 1);
    assert.match(rCcBad.stderr, /npx ccusage daily --json/i);

    // 8. Now import ccusage covering `2024-01-15` ($33.33) -> rebalances tokscale row down to $0 automatically!
    const ccFile = join(home, "cc.json");
    writeFileSync(ccFile, JSON.stringify({
      daily: [{
        period: "2024-01-15",
        modelBreakdowns: [{
          modelName: "claude-opus-5",
          inputTokens: 1000,
          outputTokens: 500,
          cost: 33.33,
        }],
      }],
    }));
    const rCc = runCli(["import", "--from", "ccusage", ccFile, "--json"]);
    assert.equal(rCc.status, 0, rCc.stderr);
    const ccJson = JSON.parse(rCc.stdout);
    assert.equal(ccJson.ok, true);
    assert.ok(ccJson.summary.rebalanced >= 1, "ccusage import must rebalance stored external imports");

    const finalRecords = readRecords(storePath);
    const tokAfter = finalRecords.filter((r) => r.provider === "tokscale" && r.ts.startsWith("2024-01-15"));
    assert.equal(tokAfter.length, 1);
    assert.equal(tokAfter[0].usdEst, 0, "tokscale 2024-01-15 must drop to $0 once ccusage covers that day");
    assert.equal(tokAfter[0].rawAmount, 33.33, "stated rawAmount stays preserved for future rebalancing");
  });
});

// Sanity check that writeRecords + readRecords round-trips all external import shapes cleanly
test("all external import records survive JSONL write/read round-trip intact", () => {
  withTempDir((dir) => {
    const store = join(dir, "records.jsonl");
    const waka = parseWakaTimeExport(JSON.stringify({ days: [{ date: "2026-05-01", grand_total: { total_seconds: 900 } }] }));
    assert.equal(waka.ok, true);
    if (!waka.ok) return;
    const applied = applyExternalImport([], waka.history);
    writeRecords(store, applied.records);
    assert.deepEqual(readRecords(store), applied.records);
  });
});
