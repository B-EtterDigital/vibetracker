import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { storedImportRows } from "../../../../core/src/import/records.ts";
import { parseViberankProfile } from "../../../../core/src/import/viberank.ts";
import { buildDemoProfile } from "../demo-profile.ts";
import { mergeImportsIntoProfile, type IdentityImportRow } from "../import-merge.ts";
import { ownsViberankHandle } from "../import-owner.ts";
import { stripCost } from "../profile-redact.ts";

const route = readFileSync("packages/web/src/app/api/import/save/route.ts", "utf8");
const migration = readFileSync("supabase/migrations/20261128120000_vibetracker_identity_imports.sql", "utf8");
const usd = (rows: ReadonlyArray<{ usd: number }>) => Math.round(rows.reduce((sum, row) => sum + row.usd, 0) * 100) / 100;
const ops = (rows: ReadonlyArray<{ ops: number }>) => rows.reduce((sum, row) => sum + row.ops, 0);

function row(day: string, model: string, statedUsd: number): IdentityImportRow {
  return { source: "viberank", ref: "sample-viber", day, model, statedUsd };
}

test("imports add only the spend the profile's own coding days do not cover, and never an operation", () => {
  // One coding day of its own, with nothing on the days around it.
  const base = buildDemoProfile();
  const ownDay = { provider: "claude-code", category: "coding", date: "2025-05-05", ops: 7, credits: 0, usd: 100 };
  const profile = { ...base, providerDays: [ownDay], usageDays: [{ date: ownDay.date, ops: 7, credits: 0, usd: 100 }] };
  const ownUsd = 100;
  const merged = mergeImportsIntoProfile(profile, [
    row("2024-01-10", "claude-opus-5", 30),                 // a day the upload does not have
    row("2024-01-10", "(other models)", 10),
    row(ownDay.date, "gpt-5.5", ownUsd + 5),                 // a day the upload has: only 5 is new
  ]);
  const imported = merged.providerDays.filter((d) => d.provider === "viberank");
  assert.deepEqual(imported.map((d) => [d.date, d.usd]).sort(), [["2024-01-10", 40], [ownDay.date, 5]].sort());
  assert.equal(usd(merged.providers.filter((p) => p.provider === "viberank")), 45);
  assert.equal(Math.round(((merged.latest?.total_usd ?? 0) - (profile.latest?.total_usd ?? 0)) * 100) / 100, 45);
  // Operations and credits are exactly what the upload had.
  assert.equal(ops(merged.providers), ops(profile.providers));
  assert.equal(ops(merged.usageDays), ops(profile.usageDays));
  assert.ok(merged.providers.filter((p) => p.provider === "viberank").every((p) => p.ops === 0 && p.credits === 0));
  // The new day exists, with no operations; the merged list stays in date order.
  const added = merged.usageDays.find((d) => d.date === "2024-01-10")!;
  assert.deepEqual([added.ops, added.usd], [0, 40]);
  assert.deepEqual(merged.usageDays.map((d) => d.date), [...merged.usageDays.map((d) => d.date)].sort());
  assert.deepEqual(merged.imports, [{ source: "viberank", ref: "sample-viber", days: 2, firstDay: "2024-01-10", lastDay: ownDay.date }]);
  // The original is not touched.
  assert.ok(!profile.providers.some((p) => p.provider === "viberank"));
});

test("for a viewer without cost, every imported amount is gone", () => {
  const merged = mergeImportsIntoProfile(buildDemoProfile(), [row("2024-01-10", "claude-opus-5", 30)]);
  const stripped = stripCost(merged);
  const amounts: number[] = [];
  JSON.stringify(stripped, (key, value) => { if ((key === "usd" || key === "total_usd") && typeof value === "number") amounts.push(value); return value; });
  assert.ok(amounts.every((value) => value === 0));
  assert.ok(!JSON.stringify(stripped.imports).match(/usd|\d+\.\d/), "the import summary carries no amount");
});

test("no imports, nothing counted, or no upload: the profile comes back unchanged", () => {
  const profile = buildDemoProfile();
  assert.equal(mergeImportsIntoProfile(profile, []), profile);
  assert.equal(mergeImportsIntoProfile({ ...profile, latest: null }, [row("2024-01-10", "m", 5)]).latest, null);
  const day = profile.providerDays.find((d) => d.usd > 1)!;
  const covered = mergeImportsIntoProfile(profile, [row(day.date, "m", 0.5)]);
  assert.equal(covered, profile, "an import fully covered by the upload adds nothing");
});

test("a day's non-coding spend does not cover an imported coding day", () => {
  const base = buildDemoProfile();
  const day = "2024-02-02";
  const profile = { ...base, providerDays: [{ provider: "higgsfield", category: "video", date: day, ops: 3, credits: 9, usd: 500 }] };
  const merged = mergeImportsIntoProfile(profile, [row(day, "claude-opus-5", 40)]);
  assert.deepEqual(merged.providerDays.filter((d) => d.provider === "viberank").map((d) => d.usd), [40]);
});

test("stored rows are the source's own figures, one per model per day", () => {
  const parsed = parseViberankProfile(readFileSync("packages/core/src/import/__tests__/fixtures/viberank-profile.html", "utf8"), "sample-viber");
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const rows = storedImportRows(parsed.history);
  const listed = parsed.history.days.reduce((sum, day) => sum + day.usd, 0);
  assert.ok(Math.abs(rows.reduce((sum, r) => sum + r.stated_usd, 0) - listed) < 0.5);
  assert.equal(new Set(rows.map((r) => `${r.day}|${r.model}`)).size, rows.length, "the table's primary key holds");
  assert.ok(rows.length <= 40_000, "fits the migration's limit");
  assert.ok(rows.every((r) => r.model.length >= 1 && r.model.length <= 96 && r.stated_usd >= 0));
});

test("a Viberank history is saved only for the viber whose GitHub login it carries", () => {
  const owner = { identityId: "id", login: "Sample-Viber", handle: "sample-viber" };
  assert.equal(ownsViberankHandle(owner, "sample-viber"), true);
  assert.equal(ownsViberankHandle(owner, "someone-else"), false);
  // The route checks ownership before anything is stored, and parses the input itself.
  const check = route.indexOf("if (!ownsViberankHandle(owner, handle))");
  const store = route.indexOf('admin.rpc("vibetracker_replace_identity_import", {\n    p_identity_id: owner.identityId');
  assert.ok(check > 0 && store > check);
  assert.match(route, /lookupImportOwner\(admin, request\.headers\.get\("authorization"\)\)/);
  assert.match(route, /result = parseCcusageExport\(text\)/);
  assert.doesNotMatch(route, /body\.(days|rows|usd|preview)/, "no number from the browser is used");
  assert.match(route, /code: "not_available"/, "before the migration, saving says so instead of failing");
});

test("the migration keeps imports private and matches what the web writes", () => {
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all on public\.vibetracker_identity_imports from anon, authenticated/);
  assert.match(migration, /revoke all on function public\.vibetracker_replace_identity_import\(uuid, text, text, jsonb\) from public, anon, authenticated/);
  assert.match(migration, /security definer\s+set search_path = ''/);
  assert.match(migration, /primary key \(identity_id, source, day, model\)/);
  for (const column of ["day", "model", "stated_usd", "stated_tokens"]) assert.match(migration, new RegExp(`r\\.${column}`));
});
