import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseCcusageExport } from "../ccusage.ts";
import { applyImport, isImportRecord } from "../records.ts";

const exportText = readFileSync(new URL("./fixtures/ccusage-daily.json", import.meta.url), "utf8");
const raw = JSON.parse(exportText) as { daily: Array<Record<string, unknown>>; totals: Record<string, number> };

test("a captured ccusage daily export is read day by day, with tokens and the split by model", () => {
  const result = parseCcusageExport(exportText);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const { history, warnings } = result;
  assert.deepEqual(warnings, []);
  assert.equal(history.source, "ccusage");
  assert.equal(history.days.length, 60);
  assert.equal(history.firstDay, "2026-07-23");
  assert.equal(history.lastDay, "2026-09-22");
  // Each day is the file's own day: its cost and its token total, unchanged.
  for (const [index, day] of history.days.entries()) {
    const source = raw.daily[index];
    assert.equal(day.date, source.period);
    assert.equal(day.usd, source.totalCost);
    assert.equal(day.tokens, source.totalTokens);
    const split = day.models.reduce((sum, part) => sum + part.usd, 0);
    assert.ok(Math.abs(split - day.usd) < 0.01, `${day.date}: the models add up to the day`);
    assert.ok(day.models.every((part) => !part.model.startsWith("[")), "no agent prefix in a model name");
  }
  assert.equal(history.totals.usd, raw.totals.totalCost);
  assert.equal(history.totals.tokens, raw.totals.totalTokens);
  assert.equal(history.totals.rank, null);
});

test("the same model under two agents is one model for the day, and old exports name the day 'date'", () => {
  const result = parseCcusageExport(JSON.stringify({ daily: [{
    date: "2026-01-05",
    totalCost: 12,
    modelBreakdowns: [
      { modelName: "[codex] gpt-5.5", cost: 5, inputTokens: 100, outputTokens: 10 },
      { modelName: "[hermes] gpt-5.5", cost: 4, inputTokens: 50 },
      { modelName: "claude-opus-5", cost: 3, cacheReadTokens: 7 },
      { modelName: "empty", cost: 0 },
    ],
  }] }));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.history.days, [{
    date: "2026-01-05", usd: 12, tokens: 167,
    models: [{ model: "gpt-5.5", usd: 9, tokens: 160 }, { model: "claude-opus-5", usd: 3, tokens: 7 }],
  }]);
});

test("a file that is not a ccusage daily export says what to run instead", () => {
  const notJson = parseCcusageExport("date,cost\n2026-01-01,3");
  assert.equal(notJson.ok === false && notJson.code, "not_this_source");
  assert.match(notJson.ok ? "" : notJson.message, /npx ccusage daily --json/);
  const monthly = parseCcusageExport(JSON.stringify({ monthly: [{ month: "2026-01", totalCost: 3 }] }));
  assert.match(monthly.ok ? "" : monthly.message, /not the daily one/);
  const blank = parseCcusageExport("");
  assert.equal(blank.ok === false && blank.code, "empty_input");
  const empty = parseCcusageExport(JSON.stringify({ daily: [{ period: "2026-01-01", totalCost: 0, modelBreakdowns: [] }] }));
  assert.equal(empty.ok === false && empty.code, "no_history");
});

test("a ccusage import is stored under its own source and labelled as imported", () => {
  const result = parseCcusageExport(exportText);
  assert.ok(result.ok);
  if (!result.ok) return;
  const { records, summary } = applyImport([], result.history);
  assert.ok(records.every((record) => record.provider === "ccusage-import" && isImportRecord(record) && record.quantity === 0));
  assert.ok(Math.abs(summary.countedUsd - raw.totals.totalCost) < 0.05);
});
