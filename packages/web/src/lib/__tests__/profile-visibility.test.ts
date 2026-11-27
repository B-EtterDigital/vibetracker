import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_VISIBILITY,
  SECTION_KEYS,
  accessFor,
  cleanPass,
  completeVisibility,
  closedResolution,
  defaultResolution,
  effectiveAudiences,
  parseResolution,
  resolveVisibility,
  sanitizeSignals,
  sectionCopy,
} from "../profile-visibility.ts";
import { redactForViewer, spendPercentiles, stripCost } from "../profile-redact.ts";
import { buildDemoProfile } from "../demo-profile.ts";

const ALL_ON = Object.fromEntries(SECTION_KEYS.map((key) => [key, true])) as Record<(typeof SECTION_KEYS)[number], boolean>;

test("defaults keep today's public sections and hide money and module summaries", () => {
  const access = accessFor(DEFAULT_VISIBILITY, "everyone");
  for (const key of ["cost_value", "c0bench", "c0proxy", "c0fleet"] as const) assert.equal(access[key], false, key);
  for (const key of ["profile_public", "hexagon", "headline_stats", "models_coding", "models_media", "skills", "activity_timeline", "leaderboard_rank"] as const) {
    assert.equal(access[key], true, key);
  }
  assert.equal(SECTION_KEYS.length, 12);
  assert.deepEqual(sectionCopy().map((s) => s.key), [...SECTION_KEYS]);
});

test("a stored map is partial, unknown keys are dropped and unknown values hide", () => {
  const map = completeVisibility({ cost_value: "everyone", skills: "frends", nope: "everyone" });
  assert.equal(map.cost_value, "everyone");
  assert.equal(map.skills, "none");
  assert.equal(map.hexagon, "everyone");
  assert.equal("nope" in map, false);
  assert.deepEqual(completeVisibility(null), DEFAULT_VISIBILITY);
});

test("the master switch caps every section and tiers see what they should", () => {
  const map = completeVisibility({ profile_public: "friends_card", cost_value: "everyone", skills: "none" });
  const effective = effectiveAudiences(map);
  assert.equal(effective.hexagon, "friends_card");
  assert.equal(effective.cost_value, "friends_card");
  assert.equal(effective.skills, "none");
  assert.equal(accessFor(map, "everyone").profile_public, false);
  assert.equal(accessFor(map, "everyone").hexagon, false);
  assert.equal(accessFor(map, "friends_card").hexagon, true);
  assert.equal(accessFor(map, "friends_card").skills, false);
  assert.equal(accessFor(map, "owner").skills, true);
  const hidden = completeVisibility({ profile_public: "none" });
  assert.ok(SECTION_KEYS.every((key) => accessFor(hidden, "friends_card")[key] === false));
});

test("the resolver answer is read strictly and fails closed", () => {
  assert.equal(parseResolution(null), null);
  assert.equal(parseResolution({ tier: "admin", sections: {} }), null);
  const parsed = parseResolution({
    v: 1, tier: "everyone",
    sections: { profile_public: true, hexagon: "yes", c0fleet: true },
    signals: { c0fleet: { machines: 4, cores: 32, platforms: ["linux", "build-box-07.internal", "darwin"] }, c0bench: { runs: 9 } },
    audiences: { hexagon: "none" },
  });
  assert.ok(parsed);
  assert.equal(parsed.sections.profile_public, true);
  assert.equal(parsed.sections.hexagon, false, "a non-boolean section reads as hidden");
  assert.equal(parsed.sections.cost_value, false, "a missing section reads as hidden");
  assert.deepEqual(parsed.signals.c0fleet, { machines: 4, cores: 32, platforms: ["Linux", "macOS"] });
  assert.equal(parsed.signals.c0bench, undefined, "a summary for a hidden section is dropped");
  assert.equal(parsed.audiences, null, "audiences are only read for the owner");
  const owner = parseResolution({ tier: "owner", sections: ALL_ON, signals: {}, audiences: { cost_value: "friends_card", skills: "oops" } });
  assert.equal(owner?.audiences?.cost_value, "friends_card");
  assert.equal(owner?.audiences?.skills, "none");
});

test("module summaries keep only clean counts", () => {
  const out = sanitizeSignals({
    c0bench: { runs: 12.4, lanes: -3, models: "9", measuredAt: "2026-11-27T09:00:00Z", note: "secret task text" },
    c0proxy: { cachedSharePct: 140, providers: 5 },
    c0fleet: { platforms: ["sing", "song"] },
  }, ALL_ON);
  assert.deepEqual(out.c0bench, { runs: 12, measuredAt: "2026-11-27T09:00:00Z" });
  assert.deepEqual(out.c0proxy, { providers: 5 });
  assert.equal(out.c0fleet, undefined, "a summary with nothing readable is absent, never zero");
});

test("a resolver that is not installed gives the defaults; one that fails or answers garbage shows nothing", async () => {
  const events: string[] = [];
  const report = (event: string) => { events.push(event); };
  // Not installed: nobody has saved a choice, so the documented defaults are the truth.
  const missing = await resolveVisibility("Demo", null, async () => ({ data: null, error: { message: "function not found", code: "PGRST202" } }), report);
  assert.deepEqual(missing, defaultResolution());
  // Installed and failing: an owner may have hidden the profile, so nothing is shown.
  const failed = await resolveVisibility("demo", null, async () => ({ data: null, error: { message: "statement timeout", code: "57014" } }), report);
  const threw = await resolveVisibility("demo", null, async () => { throw new Error("network"); }, report);
  const garbage = await resolveVisibility("demo", null, async () => ({ data: "nope", error: null }), report);
  for (const closed of [failed, threw, garbage]) {
    assert.deepEqual(closed, closedResolution());
    assert.equal(closed.source, "closed");
    assert.ok(Object.values(closed.sections).every((visible) => visible === false));
  }
  assert.deepEqual(events, [
    "profile.visibility.fallback", "profile.visibility.closed", "profile.visibility.closed", "profile.visibility.closed",
  ]);
  let asked: unknown = null;
  const ok = await resolveVisibility("DeMo", "11111111-2222-4333-8444-555555555555", async (args) => {
    asked = args;
    return { data: { tier: "friends_card", sections: ALL_ON, signals: {} }, error: null };
  }, report);
  assert.equal(ok.tier, "friends_card");
  assert.equal(ok.source, "resolver");
  assert.deepEqual(asked, { p_handle: "demo", p_pass: "11111111-2222-4333-8444-555555555555" });
});

test("a pass must be a uuid", () => {
  assert.equal(cleanPass("11111111-2222-4333-8444-555555555555"), "11111111-2222-4333-8444-555555555555");
  assert.equal(cleanPass(["11111111-2222-4333-8444-555555555555", "x"]), "11111111-2222-4333-8444-555555555555");
  assert.equal(cleanPass("demo"), null);
  assert.equal(cleanPass("' or 1=1 --"), null);
  assert.equal(cleanPass(undefined), null);
});

test("stripping cost leaves no dollar amount and no credit count anywhere in the profile", () => {
  const profile = buildDemoProfile();
  assert.ok((profile.latest?.total_usd ?? 0) > 0, "the fixture carries spend");
  assert.ok((profile.latest?.total_credits ?? 0) > 0, "the fixture carries credits");
  const stripped = stripCost(profile);
  const amounts: number[] = [];
  const credits: number[] = [];
  JSON.stringify(stripped, (key, value) => {
    if ((key === "usd" || key === "total_usd" || key === "cost") && typeof value === "number") amounts.push(value);
    // Credits are what a provider bills in; they count as cost (ruled 2026-11-27).
    if ((key === "credits" || key === "total_credits") && typeof value === "number") credits.push(value);
    return value;
  });
  assert.ok(amounts.length > 100);
  assert.ok(amounts.every((value) => value === 0));
  assert.ok(credits.length > 100);
  assert.ok(credits.every((value) => value === 0));
  assert.equal(stripped.usageDays.length, profile.usageDays.length);
  assert.deepEqual(stripped.usageDays.map((d) => d.ops), profile.usageDays.map((d) => d.ops));
  assert.ok((profile.latest?.total_usd ?? 0) > 0, "the original is not mutated");
  assert.ok((profile.latest?.total_credits ?? 0) > 0, "the original is not mutated");
});

test("calendar percentiles keep the order of days and carry no amount", () => {
  const days = [
    { date: "2026-01-01", ops: 1, usd: 5 },
    { date: "2026-01-02", ops: 0, usd: 0 },
    { date: "2026-01-03", ops: 2, usd: 7000 },
    { date: "2026-01-04", ops: 3, usd: 40 },
  ];
  const out = spendPercentiles(days);
  assert.deepEqual(out.map((d) => d.usd), [33, 0, 100, 67]);
  assert.ok(out.every((d) => d.usd <= 100));
});

test("another route cannot read a hidden section", () => {
  const profile = buildDemoProfile();
  const out = redactForViewer(profile, { cost_value: false, models_coding: false, models_media: true, activity_timeline: false, leaderboard_rank: false });
  assert.equal(out.usageDays.length, 0);
  assert.equal((out.agents ?? []).length, 0);
  assert.equal(out.rank, null);
  assert.ok(out.providerModels.every((row) => ["image", "video", "music", "voice", "audio", "threed", "3d"].includes(String(row.category))));
  assert.ok(out.providers.every((row) => row.usd === 0));
});
