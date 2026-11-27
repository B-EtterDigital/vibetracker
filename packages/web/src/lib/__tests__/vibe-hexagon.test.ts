import assert from "node:assert/strict";
import test from "node:test";
import { HEX_SCALE, buildVibeHexagon, logScore } from "../vibe-hexagon.ts";
import { buildDemoProfile } from "../demo-profile.ts";
import type { ProfileView } from "../data.ts";

const input = { showCodingModels: true, showMediaModels: true, categoryLabel: (id: string) => id, agentLabel: (id: string) => id };

function empty(): ProfileView {
  return {
    handle: "nobody", created_at: "2026-01-01", isPremium: false, latest: null,
    providers: [], usageDays: [], categories: [], providerDays: [], providerModels: [], trustSignals: [],
  };
}

test("log scores run from the floor to the ceiling", () => {
  assert.equal(logScore(0, 10, 1000), 0);
  assert.equal(logScore(10, 10, 1000), 0);
  assert.equal(Math.round(logScore(100, 10, 1000)), 50);
  assert.equal(logScore(1000, 10, 1000), 100);
  assert.equal(logScore(1e9, 10, 1000), 100);
  assert.equal(Math.round(logScore(1e9, HEX_SCALE.tokensFloor, HEX_SCALE.tokensCeiling)), 56);
  assert.ok(logScore(99.3e9, HEX_SCALE.tokensFloor, HEX_SCALE.tokensCeiling) < 95, "a hundred billion tokens is not yet the ceiling");
});

test("the sample profile draws six axes with scores between 0 and 100", () => {
  const hexagon = buildVibeHexagon(buildDemoProfile(), input);
  assert.deepEqual(hexagon.axes.map((a) => a.id), ["volume", "range", "rhythm", "orchestration", "efficiency", "output"]);
  for (const axis of hexagon.axes) {
    if (axis.score != null) assert.ok(axis.score >= 0 && axis.score <= 100, `${axis.id} ${axis.score}`);
    assert.ok(axis.label && axis.question && axis.headline && axis.grade);
  }
  assert.ok(hexagon.measured >= 3);
  assert.ok(hexagon.strongest);
  assert.equal(hexagon.through, "Jul 1, 2026");
});

test("an axis with no inputs is not measured, never zero", () => {
  const hexagon = buildVibeHexagon(empty(), input);
  assert.equal(hexagon.measured, 0);
  assert.ok(hexagon.axes.every((axis) => axis.score === null));
  assert.equal(hexagon.strongest, null);
  assert.match(hexagon.shape, /Not enough data/);
});

test("no text the hexagon produces carries a dollar amount", () => {
  const hexagon = buildVibeHexagon(buildDemoProfile(), input);
  assert.doesNotMatch(JSON.stringify(hexagon), /\$|usd/i);
});

test("model and agent names appear only when their section is visible", () => {
  const profile = buildDemoProfile();
  const open = buildVibeHexagon(profile, input);
  const closed = buildVibeHexagon(profile, { ...input, showCodingModels: false, showMediaModels: false });
  const names = (h: typeof open) => h.axes.filter((a) => a.id === "volume" || a.id === "orchestration").flatMap((a) => a.top.map((row) => row.label));
  assert.equal(names(closed).length, 0);
  if (profile.providerModels.length > 0) assert.ok(names(open).length > 0);
  assert.deepEqual(closed.axes.map((a) => a.score), open.axes.map((a) => a.score), "hiding names never changes a score");
});

test("rhythm reads the last 90 tracked days and a 30-day change", () => {
  const profile = empty();
  profile.providers = [{ provider: "claude-code", ops: 500, credits: 0, usd: 100 }];
  profile.usageDays = Array.from({ length: 120 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
    const on = i >= 90 || i % 2 === 0;
    return { date, ops: on ? 5 : 0, credits: 0, usd: on ? 1 : 0 };
  });
  const rhythm = buildVibeHexagon(profile, input).axes.find((a) => a.id === "rhythm");
  assert.ok(rhythm);
  assert.equal(rhythm.score, Math.round((100 * (30 + 30)) / 90));
  assert.equal(rhythm.delta?.direction, "up");
  assert.match(rhythm.delta?.text ?? "", /30 active days, \+15/);
  assert.match(rhythm.facts.find((row) => row.label === "Current streak")?.value ?? "", /^30 days$/);
});
