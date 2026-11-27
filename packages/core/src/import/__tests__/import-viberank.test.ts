import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseViberankProfile, viberankHandleFrom, viberankProfileUrl } from "../viberank.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const profilePage = fixture("viberank-profile.html");
const notFoundPage = fixture("viberank-not-found.html");

// The dates the captured page lists, read straight from its text, independent of the parser.
const flight = [...profilePage.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)]
  .map((match) => JSON.parse(match[1]) as string).join("");
const listedDates = [...flight.matchAll(/\{"date":"(\d{4}-\d{2}-\d{2})","total":/g)].map((match) => match[1]);

test("a captured Viberank profile page is read as it stands: every listed day, nothing else", () => {
  const result = parseViberankProfile(profilePage, "sample-viber");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const { history, warnings } = result;
  assert.deepEqual(warnings, []);
  assert.equal(history.source, "viberank");
  assert.equal(history.ref, "sample-viber");
  assert.equal(history.days.length, 354);
  assert.deepEqual(history.days.map((day) => day.date), [...listedDates].sort(), "exactly the dates the page lists");
  assert.equal(history.firstDay, "2025-06-22");
  assert.equal(history.lastDay, "2026-11-15");
  assert.equal(new Set(history.days.map((day) => day.date)).size, history.days.length);

  // The daily list and the page's own total agree.
  const listed = history.days.reduce((sum, day) => sum + day.usd, 0);
  assert.ok(history.totals.usd !== null && Math.abs(listed - history.totals.usd) < 0.01);
  assert.equal(history.totals.rank, 42);
  assert.ok((history.totals.tokens ?? 0) > 0);

  // 248 of the 354 days carry a split by model; the older ones have none, and none is made up.
  const withModels = history.days.filter((day) => day.models.length > 0);
  assert.equal(withModels.length, 248);
  for (const day of history.days) {
    assert.ok(day.usd >= 0 && Number.isFinite(day.usd));
    for (const part of day.models) assert.ok(part.model.length > 0 && part.usd > 0);
    const split = day.models.reduce((sum, part) => sum + part.usd, 0);
    assert.ok(split <= day.usd + 0.01, `${day.date}: the split never exceeds the day's total`);
  }
  // Tokens are a lifetime figure on Viberank. No day carries a token count.
  assert.ok(history.days.every((day) => day.tokens === null));
});

test("the page Viberank serves for an unknown handle is reported as a missing profile", () => {
  const result = parseViberankProfile(notFoundPage, "no-such-viber-9x7q2");
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "profile_not_found");
  assert.match(result.message, /no-such-viber-9x7q2/);
});

test("input that cannot be imported fails with the reason, and never with a guess", () => {
  const empty = parseViberankProfile("   ");
  assert.equal(empty.ok === false && empty.code, "empty_input");

  const other = parseViberankProfile("<html><body><h1>Some other site</h1></body></html>");
  assert.equal(other.ok === false && other.code, "not_this_source");

  // The same real page with its data taken out: the site is recognised, the data is gone.
  const gutted = profilePage.replaceAll('\\"daily\\":[', '\\"days\\":[');
  assert.notEqual(gutted, profilePage);
  const changed = parseViberankProfile(gutted, "sample-viber");
  assert.equal(changed.ok === false && changed.code, "format_changed");
  assert.match(changed.ok ? "" : changed.message, /Nothing was imported/);

  const noDays = parseViberankProfile(JSON.stringify({ daily: [], handle: "sample-viber", totalCost: 0 }));
  assert.equal(noDays.ok === false && noDays.code, "no_history");

  const huge = parseViberankProfile("x".repeat(8_000_001));
  assert.equal(huge.ok === false && huge.code, "not_this_source");
});

test("a saved JSON document with the same daily list is read the same way, and bad entries are left out", () => {
  const result = parseViberankProfile(JSON.stringify({
    daily: [
      { date: "2026-03-02", total: 12.5, byModel: { "claude-opus-5": 10, "gpt-6.1-sol": 2.5, "": 4, "broken": -1 } },
      { date: "2026-03-01", total: 3, byModel: {} },
      { date: "2026-03-02", total: 999, byModel: {} },          // the same date again: the first entry stands
      { date: "2026-02-31", total: 5, byModel: {} },            // not a calendar day
      { date: "2026-03-03", total: -4, byModel: {} },           // not an amount
      { date: "2026-03-04", total: "7", byModel: {} },          // text is not an amount
      "nonsense",
    ],
  }), "sample-viber");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.history.days, [
    { date: "2026-03-01", usd: 3, tokens: null, models: [] },
    { date: "2026-03-02", usd: 12.5, tokens: null, models: [{ model: "claude-opus-5", usd: 10 }, { model: "gpt-6.1-sol", usd: 2.5 }] },
  ]);
  assert.equal(result.history.ref, "sample-viber");
  assert.deepEqual(result.history.totals, { usd: null, tokens: null, rank: null }, "a figure the source does not state stays null");
  assert.deepEqual(result.warnings, ["5 entries were unreadable and left out."]);
});

test("a total that disagrees with the daily list is said out loud", () => {
  const result = parseViberankProfile(JSON.stringify({
    daily: [{ date: "2026-03-01", total: 100, byModel: {} }],
    header: { handle: "sample-viber", rank: 3, totalCost: 250, totalTokens: 10 },
  }));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.history.totals.usd, 250);
  assert.match(result.warnings.join(" "), /total and its daily list differ/);
});

test("a handle is taken from a profile link, an @name or a bare name, and from nothing else", () => {
  assert.equal(viberankHandleFrom("https://www.viberank.app/profile/Sample-Viber"), "Sample-Viber");
  assert.equal(viberankHandleFrom("http://viberank.app/profile/sample-viber/?tab=daily#top"), "sample-viber");
  assert.equal(viberankHandleFrom("  @sample-viber "), "sample-viber");
  assert.equal(viberankHandleFrom("sample-viber"), "sample-viber");
  // Another host, a path that is not a profile, and names GitHub would not allow.
  assert.equal(viberankHandleFrom("https://evil.example/profile/sample-viber"), null);
  assert.equal(viberankHandleFrom("https://www.viberank.app.evil.example/profile/sample-viber"), null);
  assert.equal(viberankHandleFrom("https://www.viberank.app/leaderboard"), null);
  assert.equal(viberankHandleFrom("https://www.viberank.app/profile/..%2F..%2Fadmin"), null);
  assert.equal(viberankHandleFrom("-leading-hyphen"), null);
  assert.equal(viberankHandleFrom("double--hyphen"), null);
  assert.equal(viberankHandleFrom("has space"), null);
  assert.equal(viberankHandleFrom("a".repeat(40)), null);
  assert.equal(viberankHandleFrom(""), null);
  assert.equal(viberankProfileUrl("sample-viber"), "https://www.viberank.app/profile/sample-viber");
});
