import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseCcusageExport } from "../../../../core/src/import/ccusage.ts";
import { parseViberankProfile } from "../../../../core/src/import/viberank.ts";
import { previewOf } from "../import-preview.ts";

const fixtures = "packages/core/src/import/__tests__/fixtures";
const route = readFileSync("packages/web/src/app/api/import/preview/route.ts", "utf8");
const consoleSource = readFileSync("packages/web/src/app/import/import-console.tsx", "utf8");
const page = readFileSync("packages/web/src/app/import/page.tsx", "utf8");
const styles = readFileSync("packages/web/src/app/import/import.css", "utf8");

test("a preview carries the days and the summary, and nothing that identifies the file", () => {
  const cc = previewOf(parseCcusageExport(readFileSync(`${fixtures}/ccusage-daily.json`, "utf8")));
  assert.equal(cc.ok, true);
  if (!cc.ok) return;
  assert.equal(cc.preview.days.length, 60);
  assert.ok(cc.preview.listedTokens !== null && cc.preview.listedTokens > 0);
  assert.ok(cc.preview.topModels.length > 0 && cc.preview.topModels.length <= 8);
  const sum = cc.preview.days.reduce((total, day) => total + day.usd, 0);
  assert.ok(Math.abs(sum - cc.preview.listedUsd) < 0.5);

  const vr = previewOf(parseViberankProfile(readFileSync(`${fixtures}/viberank-profile.html`, "utf8"), "sample-viber"));
  assert.equal(vr.ok && vr.preview.listedTokens, null, "Viberank lists no tokens per day");
  assert.ok(vr.ok && vr.preview.stated.tokens! > 0, "its lifetime figure is shown as stated, not imported");

  const bad = previewOf(parseViberankProfile(readFileSync(`${fixtures}/viberank-not-found.html`, "utf8"), "x"));
  assert.deepEqual(bad.ok ? null : bad.code, "profile_not_found");
});

test("the preview route fetches viberank.app only, follows no redirect, and stores nothing", () => {
  assert.match(route, /const handle = viberankHandleFrom\(input\);/);
  assert.match(route, /fetch\(viberankProfileUrl\(handle\)/);
  assert.match(route, /redirect: "error"/);
  assert.match(route, /AbortSignal\.timeout\(FETCH_TIMEOUT_MS\)/);
  assert.match(route, /revalidate: 600/);
  assert.doesNotMatch(route, /\.insert\(|\.upsert\(|\.update\(|supabase/i);
});

test("a ccusage file is read in the browser and never sent", () => {
  assert.match(consoleSource, /"use client"/);
  assert.match(consoleSource, /previewOf\(parseCcusageExport\(text\)\)/);
  const fileBranch = consoleSource.slice(consoleSource.indexOf("function readFile"), consoleSource.indexOf("const onDrop"));
  assert.doesNotMatch(fileBranch, /fetch\(/);
});

test("every string a person reads goes through t(), and the page works in both themes", () => {
  for (const source of [consoleSource, page]) {
    // JSX text children that are bare words would be hardcoded copy.
    // Commands are not copy: they are typed as shown in any language.
    const bare = [...source.matchAll(/>\s*([A-Za-z][A-Za-z ,.'’]{3,})\s*</g)].map((m) => m[1]).filter((text) => !text.startsWith("npx "));
    assert.deepEqual(bare, [], "no bare copy in JSX");
  }
  assert.match(styles, /\.vimport\[data-vu-theme="light"\] \{/);
  assert.doesNotMatch(styles.replace(/\.vimport(\[data-vu-theme="light"\])? \{[\s\S]*?\n\}/g, ""), /#[0-9a-f]{3,6}\b|rgba\(/i, "colours live only in the token blocks");
});
