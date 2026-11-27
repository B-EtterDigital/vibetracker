import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { NormalizedRecord } from "../../schema/record.ts";
import { aggregate } from "../../aggregate.ts";
import {
  IMPORT_SOURCES,
  NO_MODEL_DETAIL,
  OTHER_MODELS,
  applyImport,
  importSourceOfProvider,
  isImportRecord,
  isLegacyViberankSpread,
  nativeCodingUsdByDay,
  rebalanceImports,
  uncoveredUsdByDay,
} from "../records.ts";
import type { ImportedHistory } from "../types.ts";
import { parseViberankProfile } from "../viberank.ts";

const sum = (records: readonly NormalizedRecord[], pick: (record: NormalizedRecord) => number) =>
  Math.round(records.reduce((total, record) => total + pick(record), 0) * 10_000) / 10_000;
const counted = (records: readonly NormalizedRecord[]) => sum(records.filter(isImportRecord), (record) => record.usdEst ?? 0);

function history(days: Array<[string, number, Record<string, number>?]>): ImportedHistory {
  const list = days.map(([date, usd, models]) => ({
    date, usd, tokens: null, models: Object.entries(models ?? {}).map(([model, amount]) => ({ model, usd: amount })),
  }));
  return { source: "viberank", ref: "sample-viber", days: list, firstDay: list[0]?.date ?? null, lastDay: list.at(-1)?.date ?? null, totals: { usd: null, tokens: null, rank: null } };
}

// A record as this machine's own log scan writes it.
function own(ts: string, usd: number, provider = "claude-code", category: NormalizedRecord["category"] = "coding"): NormalizedRecord {
  return { ts, provider, category, operation: "message", model: "claude-opus-5", quantity: 1, unit: "token", rawAmount: 1000, rawUnit: "tokens", usdEst: usd, source: "log", confidence: "high", verified: false };
}
// A row as the first Viberank importer wrote it: a model's total spread evenly over the range.
function legacySpread(ts: string, usd: number, provider = "codex"): NormalizedRecord {
  return { ts, provider, category: "coding", operation: "import", model: "gpt-5", quantity: 0, unit: "credit", rawAmount: 0, rawUnit: "usd", usdEst: usd, source: "feed_recon", confidence: "low", verified: false };
}

test("an import is stored under its own provider, with no operations, and states what the source said", () => {
  const { records, summary } = applyImport([], history([
    ["2026-03-01", 30],
    ["2026-03-02", 100, { "claude-opus-5": 60, "gpt-6.1-sol": 30 }],
  ]));
  assert.equal(records.length, 4);
  for (const record of records) {
    assert.equal(record.provider, "viberank");
    assert.equal(record.category, "coding");
    assert.equal(record.operation, "import");
    assert.equal(record.quantity, 0, "an import never adds an operation");
    assert.equal(record.rawUnit, "usd");
    assert.equal(record.verified, false);
    assert.equal(record.confidence, "low");
    assert.equal(record.accountId, "sample-viber");
    assert.equal(isImportRecord(record), true);
  }
  assert.deepEqual(records.map((record) => [record.ts.slice(0, 10), record.model, record.rawAmount, record.usdEst]), [
    ["2026-03-01", NO_MODEL_DETAIL, 30, 30],
    ["2026-03-02", "claude-opus-5", 60, 60],
    ["2026-03-02", "gpt-6.1-sol", 30, 30],
    ["2026-03-02", OTHER_MODELS, 10, 10],   // the part of the day the split does not explain
  ]);
  assert.deepEqual(
    { stated: summary.statedUsd, counted: summary.countedUsd, overlap: summary.overlapUsd, days: summary.days, covered: summary.daysFullyCovered },
    { stated: 130, counted: 130, overlap: 0, days: 2, covered: 0 },
  );
  // Through the shared rollup: spend, and nothing that reads as work, credits or tokens.
  const rolled = aggregate(records, "provider");
  assert.equal(rolled.length, 1);
  assert.equal(rolled[0].key, "viberank");
  assert.equal(rolled[0].ops, 0);
  assert.equal(rolled[0].credits, 0);
  assert.equal(importSourceOfProvider("viberank"), "viberank");
  assert.equal(importSourceOfProvider("codex"), null);
  assert.equal(IMPORT_SOURCES.viberank.label, "Viberank");
});

test("usage this machine already recorded is not counted a second time", () => {
  const existing = [
    own("2026-03-02T09:00:00.000Z", 40),                       // part of that day is already here
    own("2026-03-03T09:00:00.000Z", 500),                      // more here than the source lists
    own("2026-03-04T09:00:00.000Z", 70, "higgsfield", "video"), // not coding: no overlap with a coding import
  ];
  const { records, summary } = applyImport(existing, history([
    ["2026-03-01", 30],
    ["2026-03-02", 100, { "claude-opus-5": 75, "gpt-6.1-sol": 25 }],
    ["2026-03-03", 200, { "claude-opus-5": 200 }],
    ["2026-03-04", 50],
  ]));
  const imported = records.filter(isImportRecord);
  const byDay = new Map<string, number>();
  for (const record of imported) byDay.set(record.ts.slice(0, 10), (byDay.get(record.ts.slice(0, 10)) ?? 0) + (record.usdEst ?? 0));
  // 03-03's own records exceed its listed 200 by 300; that spare also covers its neighbours
  // 03-02 and 03-04, because the two sides may not cut the day at the same hour.
  assert.deepEqual([...byDay.entries()], [["2026-03-01", 30], ["2026-03-02", 0], ["2026-03-03", 0], ["2026-03-04", 0]]);
  assert.equal(summary.statedUsd, 380);
  assert.equal(summary.countedUsd, 30);
  assert.equal(summary.overlapUsd, 350);
  assert.equal(summary.daysFullyCovered, 3);
  // The stated amounts are all still there, so the split can be worked out again later.
  assert.equal(sum(imported, (record) => record.rawAmount), 380);
  // The machine's own records are untouched.
  assert.deepEqual(records.filter((record) => !isImportRecord(record)), existing);
});

test("what is counted for a day is split over that day's models in their own proportions, and adds up exactly", () => {
  const { records } = applyImport([own("2026-03-02T09:00:00.000Z", 40)], history([
    ["2026-03-02", 100, { "claude-opus-5": 75, "gpt-6.1-sol": 25 }],
  ]));
  const imported = records.filter(isImportRecord);
  assert.deepEqual(imported.map((record) => [record.model, record.rawAmount, record.usdEst]), [
    ["claude-opus-5", 75, 45],
    ["gpt-6.1-sol", 25, 15],
  ]);
  // Thirds do not divide evenly: the day's records still add up to the day's counted amount.
  const thirds = applyImport([own("2026-04-01T09:00:00.000Z", 0.01)], history([["2026-04-01", 1, { a: 1 / 3, b: 1 / 3, c: 1 / 3 }]]));
  assert.equal(counted(thirds.records), 0.99);
});

test("the allowance for a day cut at a different hour only reaches the day before and the day after", () => {
  const stated = new Map([["2026-03-01", 100], ["2026-03-02", 100], ["2026-03-05", 100]]);
  const ownUsd = new Map([["2026-03-02", 150], ["2026-03-03", 400]]);
  const left = uncoveredUsdByDay(stated, ownUsd);
  assert.equal(left.get("2026-03-02"), 0);     // covered by its own day
  assert.equal(left.get("2026-03-01"), 50);    // 50 spare from 03-02 reaches back one day
  assert.equal(left.get("2026-03-05"), 100);   // 03-03 is two days away: it covers nothing here
  // Spare is spent once: a day cannot cover both neighbours with the same dollars.
  const shared = uncoveredUsdByDay(new Map([["2026-03-01", 80], ["2026-03-03", 80]]), new Map([["2026-03-02", 100]]));
  assert.equal((shared.get("2026-03-01") ?? 0) + (shared.get("2026-03-03") ?? 0), 60);
  // It can only lower what is counted, never raise it.
  for (const [day, amount] of left) assert.ok(amount <= (stated.get(day) ?? 0));
});

test("importing again replaces the earlier import and the legacy even-spread rows, never stacks", () => {
  const store = [
    own("2026-03-02T09:00:00.000Z", 40),
    legacySpread("2026-03-01T00:00:00.000Z", 12.34),
    legacySpread("2026-03-02T00:00:00.000Z", 12.34, "claude-code"),
    { ...legacySpread("2026-03-02T00:00:00.000Z", 5), provider: "viberank-history" },
    // Rows that only look similar and must survive: a media feed and a non-USD import.
    { ...legacySpread("2026-03-02T00:00:00.000Z", 9, "suno"), category: "music" as const },
    { ...own("2026-03-02T00:00:00.000Z", 0, "cynaps3", "music"), operation: "import", source: "ledger" as const },
  ];
  assert.equal(store.filter(isLegacyViberankSpread).length, 3);
  const days = history([["2026-03-01", 30], ["2026-03-02", 100, { "claude-opus-5": 100 }]]);
  const first = applyImport(store, days);
  assert.equal(first.summary.removedLegacySpread, 3);
  assert.equal(first.summary.removedPriorImport, 0);
  assert.equal(first.records.filter(isLegacyViberankSpread).length, 0);
  assert.equal(first.records.filter((record) => record.provider === "suno" || record.provider === "cynaps3").length, 2);
  // The legacy rows sat under "codex" and "claude-code": they do not count as this machine's own.
  assert.deepEqual([...nativeCodingUsdByDay(store).entries()], [["2026-03-02", 40]]);

  const second = applyImport(first.records, days);
  assert.equal(second.summary.removedPriorImport, 2);
  assert.deepEqual(second.records, first.records, "the second run changes nothing");
  assert.equal(counted(second.records), 90);
});

test("when the machine's own records change, what an import counts follows, without asking the source again", () => {
  const first = applyImport([], history([["2026-03-01", 30], ["2026-03-02", 100, { "claude-opus-5": 75, "gpt-6.1-sol": 25 }]]));
  assert.equal(counted(first.records), 130);

  // A later sync brings in this machine's own logs for one of the imported days.
  const synced = [...first.records, own("2026-03-02T15:00:00.000Z", 40)];
  const balanced = rebalanceImports(synced);
  assert.equal(balanced.changed, 2);
  assert.equal(counted(balanced.records), 90);
  assert.equal(sum(balanced.records.filter(isImportRecord), (record) => record.rawAmount), 130, "the stated amounts are kept");
  assert.equal(rebalanceImports(balanced.records).changed, 0, "a second pass has nothing to do");

  // The logs go away again (a pruned store): the import counts in full again.
  const pruned = rebalanceImports(balanced.records.filter((record) => record.provider !== "claude-code"));
  assert.equal(counted(pruned.records), 130);
  assert.deepEqual(rebalanceImports([own("2026-03-02T15:00:00.000Z", 40)]), { records: [own("2026-03-02T15:00:00.000Z", 40)], changed: 0 });
});

test("the captured profile imports whole: every listed dollar is either counted or already covered", () => {
  const page = readFileSync(new URL("./fixtures/viberank-profile.html", import.meta.url), "utf8");
  const parsed = parseViberankProfile(page, "sample-viber");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const listed = parsed.history.days.reduce((total, day) => total + day.usd, 0);

  const alone = applyImport([], parsed.history);
  assert.ok(Math.abs(alone.summary.countedUsd - listed) < 0.05, "into an empty store, everything listed is counted");
  assert.equal(alone.summary.overlapUsd < 0.05, true);
  assert.equal(new Set(alone.records.map((record) => record.ts.slice(0, 10))).size, parsed.history.days.filter((day) => day.usd > 0).length);

  // With this machine's own records over part of the range, the total can only go down, and by
  // no more than what those records are worth.
  const mine = parsed.history.days.slice(-40).map((day) => own(`${day.date}T08:00:00.000Z`, day.usd * 0.5));
  const mineUsd = mine.reduce((total, record) => total + (record.usdEst ?? 0), 0);
  const merged = applyImport(mine, parsed.history);
  assert.ok(merged.summary.countedUsd < alone.summary.countedUsd);
  assert.ok(alone.summary.countedUsd - merged.summary.countedUsd <= mineUsd + 0.05);
  assert.ok(Math.abs(merged.summary.statedUsd - merged.summary.countedUsd - merged.summary.overlapUsd) < 0.001);
  // Grand total = own + counted import, which never exceeds own + stated.
  const grand = sum(merged.records, (record) => record.usdEst ?? 0);
  assert.ok(grand <= mineUsd + listed + 0.05);
  assert.ok(grand >= Math.max(mineUsd, listed) - 0.05, "and is never below the larger of the two readings");
});
