import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { aggregate } from "../../../core/src/aggregate.ts";
import type { NormalizedRecord } from "../../../core/src/schema/record.ts";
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

const FIXTURE_PROFILE_HTML = readFileSync(
  new URL("../../../core/src/import/__tests__/fixtures/viberank-profile.html", import.meta.url),
  "utf8",
);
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
  const status = init.status ?? 200;
  const res = new Response(body, { status });
  if (init.url) {
    Object.defineProperty(res, "url", { value: init.url, configurable: true });
  }
  return res;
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

  // Core aggregate AND CLI metrics both report 0 ops and 0 credits for Viberank import rows.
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
  const parsed = parseViberankProfile(JSON.stringify({
    handle: "dagga",
    totalCost: 230,
    daily: [
      { date: "2026-03-01", total: 80, byModel: { "claude-opus-5": 80 } },
      { date: "2026-03-02", total: 150, byModel: { "gpt-5.6": 100, "claude-opus-5": 50 } },
    ],
  }));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const legacyRow: NormalizedRecord = {
    ts: "2026-03-01T12:00:00.000Z",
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

  const localDay = ownCodingRecord("2026-03-02T09:00:00.000Z", 60);
  const applied = applyImport([localDay, legacyRow], parsed.history);

  assert.equal(applied.summary.statedUsd, 230);
  assert.equal(applied.summary.countedUsd, 170);
  assert.equal(applied.summary.overlapUsd, 60);
  assert.equal(applied.summary.daysFullyCovered, 0);
  assert.equal(applied.summary.removedLegacySpread, 1);

  const lines = formatViberankImportSummary(applied.summary, ["Sample warning"], {
    backupPath: "/tmp/records.jsonl.bak-import-20260303-120000",
  });
  assert.match(lines.join("\n"), /Viberank \(dagga\)/);
  assert.match(lines.join("\n"), /stated: \$230\.00/);
  assert.match(lines.join("\n"), /counted: \$170\.00/);
  assert.match(lines.join("\n"), /overlap skipped: \$60\.00/);
  assert.match(lines.join("\n"), /1 legacy spread row/);
  assert.match(lines.join("\n"), /backup: \/tmp\/records\.jsonl\.bak-import-20260303-120000/);
  assert.match(lines.join("\n"), /warning: Sample warning/);

  // Later local sync covers day 1 completely: rebalanceImports drops counted USD automatically.
  const afterSync = rebalanceImports([...applied.records, ownCodingRecord("2026-03-01T10:00:00.000Z", 80)]);
  assert.equal(afterSync.changed, 1);
  const countedAfter = afterSync.records
    .filter(isImportRecord)
    .reduce((sum, r) => sum + (r.usdEst ?? 0), 0);
  assert.equal(countedAfter, 90);
});
