import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { aggregate } from "../../../core/src/aggregate.ts";
import type { NormalizedRecord } from "../../../core/src/schema/record.ts";
import { readRecords, writeRecords } from "../../../core/src/store/jsonl.ts";
import { backupStoreBeforeImport } from "../import-backup.ts";
import { executeImportCommand, parseImportArgs } from "../import-command.ts";
import {
  applyImport,
  fetchViberankProfile,
  formatViberankImportSummary,
  isImportRecord,
  isLegacyViberankSpread,
  parseViberankProfile,
  rebalanceImports,
  viberankHandleFrom,
  viberankProfileUrl,
} from "../import-viberank.ts";
import { computeDashboardAnalytics } from "../render/metrics.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const CLI_BIN = join(REPO_ROOT, "bin", "vibetracker.mjs");
const VIBERANK_PROFILE_FIXTURE_PATH = fileURLToPath(
  new URL("../../../core/src/import/__tests__/fixtures/viberank-profile.html", import.meta.url),
);
const CCUSAGE_DAILY_FIXTURE_PATH = fileURLToPath(
  new URL("../../../core/src/import/__tests__/fixtures/ccusage-daily.json", import.meta.url),
);
const FIXTURE_PROFILE_HTML = readFileSync(VIBERANK_PROFILE_FIXTURE_PATH, "utf8");
const FIXTURE_NOT_FOUND_HTML = readFileSync(
  new URL("../../../core/src/import/__tests__/fixtures/viberank-not-found.html", import.meta.url),
  "utf8",
);

function ownCodingRecord(ts: string, usd: number, provider = "claude-code"): NormalizedRecord {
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

function mockResponse(body: string, init: { status?: number; url?: string } = {}): Response {
  const res = new Response(body, { status: init.status ?? 200 });
  if (init.url) Object.defineProperty(res, "url", { value: init.url, configurable: true });
  return res;
}

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "vt-import-viberank-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "vt-import-viberank-test-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("viberankHandleFrom accepts bare handle, @handle, and viberank.app URL only (blocks off-site hosts)", () => {
  assert.equal(viberankHandleFrom("sample-viber"), "sample-viber");
  assert.equal(viberankHandleFrom("@sample-viber"), "sample-viber");
  assert.equal(viberankHandleFrom("https://www.viberank.app/profile/sample-viber"), "sample-viber");
  assert.equal(viberankHandleFrom("https://viberank.app/profile/sample-viber?tab=daily"), "sample-viber");
  assert.equal(viberankHandleFrom("https://evil.example/profile/sample-viber"), null);
  assert.equal(viberankHandleFrom("http://127.0.0.1:8080/profile/alice"), null);
  assert.equal(viberankProfileUrl("sample-viber"), "https://www.viberank.app/profile/sample-viber");
});

test("fetchViberankProfile delegates to the shared core parser on captured Viberank HTML", async () => {
  const seenUrls: string[] = [];
  const res = await fetchViberankProfile("https://www.viberank.app/profile/sample-viber", {
    fetchImpl: (async (url) => {
      seenUrls.push(String(url));
      return mockResponse(FIXTURE_PROFILE_HTML, { status: 200, url: String(url) });
    }) as typeof fetch,
  });

  assert.deepEqual(seenUrls, ["https://www.viberank.app/profile/sample-viber"]);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.history.source, "viberank");
  assert.ok(res.history.days.length > 0);

  const applied = applyImport([], res.history);
  assert.ok(applied.records.every((r) =>
    r.provider === "viberank"
    && r.operation === "import"
    && r.quantity === 0
    && r.verified === false
    && r.confidence === "low"
    && r.rawUnit === "usd"
    && isImportRecord(r),
  ));

  // Core aggregate AND CLI dashboard metrics both report 0 ops and 0 credits for quantity-0 imports.
  const agg = aggregate(applied.records, "provider");
  assert.equal(agg.length, 1);
  assert.equal(agg[0].key, "viberank");
  assert.equal(agg[0].ops, 0);
  assert.equal(agg[0].credits, 0);

  const analytics = computeDashboardAnalytics(applied.records);
  assert.equal(analytics.totals.ops, 0);
  assert.equal(analytics.totals.credits, 0);
  assert.equal(analytics.providers.length, 1);
  assert.equal(analytics.providers[0].providerId, "viberank");
  assert.equal(analytics.providers[0].keyStatus, "imported");
  assert.equal(analytics.providers[0].ops, 0);
  assert.equal(analytics.providers[0].primaryUnitSummary, "imported");
});

test("fetchViberankProfile reports profile_not_found, off-site redirects, and invalid handles honestly", async () => {
  const notFound = await fetchViberankProfile("missing-user", {
    fetchImpl: (async (url) => mockResponse(FIXTURE_NOT_FOUND_HTML, { status: 200, url: String(url) })) as typeof fetch,
  });
  assert.equal(notFound.ok, false);
  if (!notFound.ok) assert.equal(notFound.code, "profile_not_found");

  const http404 = await fetchViberankProfile("missing-404", {
    fetchImpl: (async (url) => mockResponse("not found", { status: 404, url: String(url) })) as typeof fetch,
  });
  assert.equal(http404.ok, false);
  if (!http404.ok) assert.equal(http404.code, "profile_not_found");

  const offSite = await fetchViberankProfile("alice", {
    fetchImpl: (async () => mockResponse("<html></html>", { status: 200, url: "https://attacker.invalid/pwn" })) as typeof fetch,
  });
  assert.equal(offSite.ok, false);
  if (!offSite.ok) assert.equal(offSite.code, "not_this_source");

  const badHost = await fetchViberankProfile("https://notviberank.example/profile/alice", {
    fetchImpl: (async () => {
      throw new Error("fetch must never be called for off-site hosts");
    }) as typeof fetch,
  });
  assert.equal(badHost.ok, false);
  if (!badHost.ok) assert.equal(badHost.code, "not_this_source");
});

test("applyImport + rebalanceImports + formatViberankImportSummary avoid double-counting and purge legacy spread", () => {
  const parsed = parseViberankProfile(FIXTURE_PROFILE_HTML, "sample-viber");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const sampleDay = parsed.history.days[0];
  assert.ok(sampleDay && sampleDay.usd > 0);
  const legacyRow: NormalizedRecord = {
    ts: `${sampleDay.date}T12:00:00.000Z`,
    provider: "codex",
    category: "coding",
    operation: "import",
    model: "gpt-5.5",
    quantity: 0,
    unit: "credit",
    rawAmount: 0,
    rawUnit: "usd",
    usdEst: 50,
    source: "feed_recon",
    confidence: "low",
    verified: false,
  };
  assert.equal(isLegacyViberankSpread(legacyRow), true);

  const localDay = ownCodingRecord(`${sampleDay.date}T09:00:00.000Z`, sampleDay.usd / 2);
  const applied = applyImport([localDay, legacyRow], parsed.history);

  assert.equal(applied.summary.removedLegacySpread, 1);
  assert.ok(applied.summary.overlapUsd > 0);
  assert.ok(Math.abs(applied.summary.statedUsd - applied.summary.countedUsd - applied.summary.overlapUsd) < 0.01);

  const lines = formatViberankImportSummary(applied.summary, ["Sample warning"], {
    backupPath: "/tmp/records.jsonl.bak-import-20260303-120000",
  });
  assert.match(lines.join("\n"), /Viberank/);
  assert.match(lines.join("\n"), /stated: \$/);
  assert.match(lines.join("\n"), /counted: \$/);
  assert.match(lines.join("\n"), /overlap skipped: \$/);
  assert.match(lines.join("\n"), /1 legacy spread row/);
  assert.match(lines.join("\n"), /backup: \/tmp\/records\.jsonl\.bak-import-20260303-120000/);
  assert.match(lines.join("\n"), /warning: Sample warning/);

  // Re-running import against the same store replaces only `viberank` rows and changes nothing else.
  const second = applyImport(applied.records, parsed.history);
  assert.equal(second.summary.removedPriorImport, applied.summary.records);
  assert.deepEqual(second.records, applied.records);

  // Later local sync covers a fresh imported day completely: rebalanceImports drops its counted USD.
  const laterDay = parsed.history.days[Math.min(10, parsed.history.days.length - 1)];
  const afterSync = rebalanceImports([
    ...applied.records,
    ownCodingRecord(`${laterDay.date}T10:00:00.000Z`, laterDay.usd + 1),
  ]);
  assert.ok(afterSync.changed > 0);
  const countedLater = afterSync.records
    .filter((r) => isImportRecord(r) && r.ts.startsWith(laterDay.date))
    .reduce((sum, r) => sum + (r.usdEst ?? 0), 0);
  assert.equal(countedLater, 0);
});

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

test("parseImportArgs and executeImportCommand support viberank/ccusage, --dry-run, and reject unknown --from", async () => {
  assert.equal(parseImportArgs(["import", "cc.json"]), null);
  const vr1 = parseImportArgs(["import", "--from", "viberank", "https://www.viberank.app/profile/alice", "--dry-run"]);
  assert.ok(vr1 && !("error" in vr1) && vr1.source === "viberank" && vr1.dryRun === true);

  const vr2 = parseImportArgs(["import", "viberank", "@alice", "--json"]);
  assert.ok(vr2 && !("error" in vr2) && vr2.source === "viberank" && vr2.target === "@alice" && vr2.json === true);

  const cc = parseImportArgs(["import", "--from", "ccusage", "cc.json"]);
  assert.ok(cc && !("error" in cc) && cc.source === "ccusage" && cc.target === "cc.json");

  const unknown = parseImportArgs(["import", "--from", "unknown-source", "file.json"]);
  assert.ok(unknown && "error" in unknown);

  await withTempDirAsync(async (dir) => {
    const store = join(dir, "records.jsonl");
    const dryRes = await executeImportCommand(
      { source: "viberank", target: "sample-viber", filePath: VIBERANK_PROFILE_FIXTURE_PATH, dryRun: true, json: false },
      { storePath: store },
    );
    assert.equal(dryRes.ok, true);
    assert.equal(existsSync(store), false, "--dry-run must not write the store");
    assert.match(dryRes.lines[0], /^dry run: would import Viberank/);
    assert.doesNotMatch(dryRes.lines[0], /^imported /);

    const dryCcRes = await executeImportCommand(
      { source: "ccusage", target: CCUSAGE_DAILY_FIXTURE_PATH, dryRun: true, json: false },
      { storePath: store },
    );
    assert.equal(dryCcRes.ok, true);
    assert.equal(existsSync(store), false, "--dry-run must not write the store");
    assert.match(dryCcRes.lines[0], /^dry run: would import ccusage/);
  });
});

test("CLI E2E: vibetracker import viberank / --from viberank / --from ccusage in isolated temp HOME", () => {
  withTempDir((home) => {
    const storeDir = join(home, ".vibetracker");
    const storePath = join(storeDir, "records.jsonl");
    mkdirSync(storeDir, { recursive: true });

    // Seed one unrelated non-coding record to prove re-importing Viberank leaves it untouched.
    const mediaRecord: NormalizedRecord = {
      ts: "2026-05-01T12:00:00.000Z",
      provider: "suno",
      category: "music",
      operation: "track",
      quantity: 2,
      unit: "clip",
      rawAmount: 10,
      rawUnit: "credits",
      usdEst: 0.1,
      source: "feed_recon",
      confidence: "high",
      verified: false,
    };
    writeRecords(storePath, [mediaRecord]);

    const runCli = (args: string[]) =>
      spawnSync(process.execPath, [CLI_BIN, ...args], {
        env: { ...process.env, HOME: home, NO_COLOR: "1" },
        encoding: "utf8",
        timeout: 15_000,
      });

    // 1. First Viberank import via `--from viberank --file`
    const r1 = runCli(["import", "--from", "viberank", "sample-viber", "--file", VIBERANK_PROFILE_FIXTURE_PATH, "--json"]);
    assert.equal(r1.status, 0, r1.stderr);
    const j1 = JSON.parse(r1.stdout);
    assert.equal(j1.ok, true);
    assert.equal(j1.summary.source, "viberank");
    assert.ok(j1.backupPath && existsSync(j1.backupPath), "backup must be created before mutating existing store");
    const recordsAfterFirst = readRecords(storePath);

    // 2. Re-import via positional `import viberank --file` -> replaces ONLY viberank rows, nothing else changes
    const r2 = runCli(["import", "viberank", "sample-viber", "--file", VIBERANK_PROFILE_FIXTURE_PATH, "--json"]);
    assert.equal(r2.status, 0, r2.stderr);
    const j2 = JSON.parse(r2.stdout);
    assert.equal(j2.summary.removedPriorImport, j1.summary.records);
    assert.ok(j2.backupPath && existsSync(j2.backupPath));
    assert.deepEqual(readRecords(storePath), recordsAfterFirst, "re-importing Viberank must be strictly idempotent");

    // 3. `stats --json`: Viberank adds 0 ops and 0 credits (only the seeded Suno record contributes ops/credits)
    const rStats = runCli(["stats", "--json", "--no-color"]);
    assert.equal(rStats.status, 0, rStats.stderr);
    const stats = JSON.parse(rStats.stdout);
    assert.equal(stats.totals.ops, 2);
    assert.equal(stats.totals.credits, 10);
    const vrRow = stats.providers.find((p: { providerId: string }) => p.providerId === "viberank");
    assert.ok(vrRow);
    assert.equal(vrRow.ops, 0);
    assert.equal(vrRow.credits, 0);
    assert.equal(vrRow.keyStatus, "imported");

    // 4. Reject non-daily ccusage report with core's plain-words daily export hint
    const monthlyCc = join(home, "cc-monthly.json");
    writeFileSync(monthlyCc, JSON.stringify({ monthly: [{ month: "2026-09", totalCost: 100 }] }));
    const rBadCc = runCli(["import", "--from", "ccusage", monthlyCc]);
    assert.equal(rBadCc.status, 1);
    assert.match(rBadCc.stderr, /npx ccusage daily --json/i);

    // 5. Real captured ccusage-daily.json fixture imports `import-day` rows, creates backup, and rebalances Viberank
    const viberankCountedBefore = readRecords(storePath)
      .filter(isImportRecord)
      .reduce((sum, r) => sum + (r.usdEst ?? 0), 0);
    const rCc = runCli(["import", "--from", "ccusage", CCUSAGE_DAILY_FIXTURE_PATH, "--json"]);
    assert.equal(rCc.status, 0, rCc.stderr);
    const jCc = JSON.parse(rCc.stdout);
    assert.equal(jCc.ok, true);
    assert.ok(jCc.summary.records > 0);
    assert.ok(jCc.summary.rebalanced > 0, "ccusage import must rebalance overlapping Viberank rows");
    assert.ok(jCc.backupPath && existsSync(jCc.backupPath));

    const viberankCountedAfter = readRecords(storePath)
      .filter(isImportRecord)
      .reduce((sum, r) => sum + (r.usdEst ?? 0), 0);
    assert.ok(viberankCountedAfter < viberankCountedBefore, "overlapping Viberank spend must decrease after ccusage import");
    assert.equal(
      readRecords(storePath).filter((r) => r.provider === "suno").length,
      1,
      "unrelated media records must survive untouched",
    );
  });
});
