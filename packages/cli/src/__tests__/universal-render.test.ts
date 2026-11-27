import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { NormalizedRecord } from "../../../core/src/schema/record.ts";
import { inspectByokKeyBindings } from "../adapters/index.ts";
import { BYOK_PROVIDERS, detectLocalClis } from "../registry/index.ts";
import {
  buildByokJson,
  buildDashboardJson,
  computeDashboardAnalytics,
  renderByokCsv,
  renderByokMatrix,
  renderDashboard,
  renderDashboardCsv,
  renderDoctorAudit,
  renderLiveProbeReport,
  visibleLength,
} from "../render/index.ts";

const ANSI_PATTERN = /\x1b\[[0-9;]*m/;

const SAMPLE_RECORDS: NormalizedRecord[] = [
  {
    ts: "2026-11-26T10:00:00Z",
    provider: "claude-code",
    category: "coding",
    operation: "message",
    model: "claude-opus-4-8",
    quantity: 1,
    unit: "token",
    rawAmount: 500_000,
    rawUnit: "tokens",
    tokenUsage: { input: 50_000, output: 10_000, cacheRead: 420_000, cacheCreate: 20_000 },
    usdEst: 0.835,
    source: "log",
    confidence: "high",
    verified: false,
  },
  {
    ts: "2026-11-27T09:00:00Z",
    provider: "openrouter",
    category: "llm",
    operation: "chat",
    model: "openai/gpt-5.5",
    quantity: 1,
    unit: "token",
    rawAmount: 120_000,
    rawUnit: "tokens",
    tokenUsage: { input: 80_000, output: 20_000, cacheRead: 20_000, cacheCreate: 0 },
    usdEst: 1.01,
    source: "ledger",
    confidence: "high",
    verified: false,
  },
  {
    ts: "2026-11-27T11:00:00Z",
    provider: "fal",
    category: "image",
    operation: "text-to-image",
    model: "fal-ai/flux-2-pro",
    quantity: 12,
    unit: "image",
    rawAmount: 12,
    rawUnit: "images",
    outputQuantity: 12,
    outputUnit: "image",
    usdEst: 0.66,
    source: "ledger",
    confidence: "high",
    verified: false,
  },
  {
    ts: "2026-11-25T15:00:00Z",
    provider: "elevenlabs",
    category: "audio",
    operation: "tts",
    model: "eleven_multilingual_v2",
    quantity: 5000,
    unit: "character",
    rawAmount: 5000,
    rawUnit: "characters",
    usdEst: 1.2,
    source: "ledger",
    confidence: "high",
    verified: false,
  },
  {
    ts: "2026-11-24T18:00:00Z",
    provider: "vectorizer",
    category: "other",
    operation: "vectorize",
    model: "vectorizer-v1",
    quantity: 3,
    unit: "credit",
    rawAmount: 3,
    rawUnit: "credits",
    source: "ledger",
    confidence: "medium",
    verified: false,
  },
];

function assertBoxInvariants(output: string, expectedWidth: number, expectNoAnsi: boolean, label: string): void {
  const lines = output.split("\n");
  assert.ok(lines.length >= 6, `${label}: too few lines`);
  for (const [idx, line] of lines.entries()) {
    if (expectNoAnsi) {
      assert.doesNotMatch(line, ANSI_PATTERN, `${label} line ${idx + 1} must not contain ANSI codes`);
    }
    assert.equal(
      visibleLength(line),
      expectedWidth,
      `${label} line ${idx + 1} width mismatch (got ${visibleLength(line)}, expected ${expectedWidth}): ${line}`,
    );
  }
}

test("dashboard, byok, live, and doctor renderers maintain exact box alignment at 80 and 130 cols and honor --no-color", () => {
  const bindings = inspectByokKeyBindings({
    env: { OPENROUTER_API_KEY: "sk-or-v1-demo12345678901234567890", FAL_KEY: "id:secret12345678901234567890" },
    c0vibeConfiguredIds: new Set(["groq"]),
    c0vibeLedgerProviderIds: new Set(["elevenlabs"]),
  });
  const analytics = computeDashboardAnalytics(SAMPLE_RECORDS, {
    keyBindings: bindings,
    nowIso: "2026-11-27T20:00:00Z",
  });

  assert.equal(analytics.totals.totalByokProviders, 37);
  assert.equal(analytics.totals.activeByokProviders, 4);
  assert.equal(analytics.totals.activeCliProviders, 1);
  assert.ok(analytics.totals.cacheSavingsUsd > 0, "cache-read savings should be computed for cached tokens");
  assert.equal(analytics.totals.currentStreakDays, 4);

  const liveSummary = {
    probedAt: "2026-11-27T20:00:00Z",
    elapsedMs: 148,
    timeoutMs: 4000,
    concurrency: 6,
    readOnly: true as const,
    counts: { total: 2, ok: 1, noLiveApi: 1, unauthorized: 0, timeout: 0, rateLimited: 0, error: 0, notConfigured: 0 },
    results: [
      {
        providerId: "openrouter",
        providerName: "OpenRouter",
        category: "chat" as const,
        status: "OK" as const,
        httpStatus: 200,
        latencyMs: 112,
        keySource: "env:OPENROUTER_API_KEY",
        balanceText: "$42.00 rem · $8.00 used",
        remainingUsd: 42,
        usedUsd: 8,
        detail: "OpenRouter credits $50.00 total",
      },
      {
        providerId: "groq",
        providerName: "Groq (Whisper / LLM)",
        category: "audio" as const,
        status: "NO_LIVE_API" as const,
        latencyMs: 0,
        keySource: "configured (c0vibe)",
        detail: "no public balance API — tracked via local ledger",
      },
    ],
  };

  const doctorInput = {
    configPath: "/tmp/config.json",
    configExists: true,
    configValid: true,
    enabledProviders: ["claude-code", "openrouter"],
    storePath: "/tmp/records.jsonl",
    storeExists: true,
    storeEncrypted: false,
    vtRecordCount: SAMPLE_RECORDS.length,
    c0vibe: {
      roots: ["/tmp/C0VIBE"],
      activeRoot: "/tmp/C0VIBE",
      records: [],
      sources: [],
      configuredByokIds: new Set(["groq"]),
      warnings: [],
    },
    localClis: detectLocalClis({ homeDir: "/nonexistent-home-vt-test", pathEnv: "" }),
    keyBindings: bindings,
    activeLedgerProviders: new Set(["claude-code", "openrouter", "fal"]),
  };

  for (const width of [80, 130]) {
    // Plain (--no-color)
    assertBoxInvariants(renderDashboard(analytics, { width, noColor: true }), width, true, `dashboard@${width}`);
    assertBoxInvariants(renderByokMatrix(bindings, analytics, { width, noColor: true }), width, true, `byok@${width}`);
    assertBoxInvariants(renderLiveProbeReport(liveSummary, { width, noColor: true, totalByokProviders: 37 }), width, true, `live@${width}`);
    assertBoxInvariants(renderDoctorAudit(doctorInput, { width, noColor: true }), width, true, `doctor@${width}`);

    // Truecolor enabled
    const coloredDash = renderDashboard(analytics, {
      width,
      forceColor: true,
      isTTY: true,
      env: { COLORTERM: "truecolor" },
    });
    assert.match(coloredDash, ANSI_PATTERN, `colored dashboard@${width} should emit ANSI`);
    assertBoxInvariants(coloredDash, width, false, `colored-dashboard@${width}`);
  }

  // Empty-state dashboard renders cleanly without crashing.
  const emptyAnalytics = computeDashboardAnalytics([], { keyBindings: bindings, nowIso: "2026-11-27T20:00:00Z" });
  const emptyOut = renderDashboard(emptyAnalytics, { width: 80, noColor: true });
  assertBoxInvariants(emptyOut, 80, true, "empty-dashboard@80");
  assert.match(emptyOut, /GETTING STARTED/);
  assert.match(emptyOut, /0\/37/);

  // JSON and CSV export shapes
  const dashJson = buildDashboardJson(analytics);
  assert.equal(dashJson.schema, "vibetracker.universal-dashboard/2.0");
  const byokJson = buildByokJson(bindings, analytics) as { totalRegistryProviders: number; providers: unknown[] };
  assert.equal(byokJson.totalRegistryProviders, 37);
  assert.equal(byokJson.providers.length, BYOK_PROVIDERS.length);

  const dashCsv = renderDashboardCsv(analytics);
  assert.match(dashCsv, /^provider,name,category,/);
  assert.match(dashCsv, /claude-code/);

  const byokCsv = renderByokCsv(bindings, analytics);
  assert.equal(byokCsv.trim().split("\n").length, 38, "CSV header + all 37 BYOK providers");
});

test("CLI end-to-end executes stats, byok, doctor, watch --once, --json, --csv, and --no-color cleanly", () => {
  const home = mkdtempSync(join(tmpdir(), "vt-e2e-home-"));
  mkdirSync(join(home, ".vibetracker"), { recursive: true });
  writeFileSync(
    join(home, ".vibetracker", "records.jsonl"),
    SAMPLE_RECORDS.map((r) => JSON.stringify(r)).join("\n") + "\n",
    "utf8",
  );
  const env = {
    ...process.env,
    HOME: home,
    NO_COLOR: "1",
    VT_NO_ANIM: "1",
    VT_NO_SURPRISES: "1",
    OPENROUTER_API_KEY: "sk-or-v1-e2etestkey12345678901234567890",
  };

  const run = (args: string[]) => spawnSync(process.execPath, ["bin/vibetracker.mjs", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 10_000,
    env,
  });

  const statsRes = run(["stats", "--no-color", "--width", "100", "--sort", "usage", "--since", "all"]);
  assert.equal(statsRes.status, 0, statsRes.stderr);
  assert.match(statsRes.stdout, /VIBE USAGE/);
  assert.match(statsRes.stdout, /CATEGORY BREAKDOWN/);
  assert.match(statsRes.stdout, /TOP MODELS LEADERBOARD/);
  assert.doesNotMatch(statsRes.stdout, ANSI_PATTERN);
  assert.ok(!statsRes.stdout.includes("e2etestkey"), "raw env secret must never appear in stats output");

  const statsJsonRes = run(["stats", "--json"]);
  assert.equal(statsJsonRes.status, 0, statsJsonRes.stderr);
  const parsedStats = JSON.parse(statsJsonRes.stdout);
  assert.equal(parsedStats.totals.totalByokProviders, 37);

  const byokRes = run(["byok", "--no-color", "--width", "100"]);
  assert.equal(byokRes.status, 0, byokRes.stderr);
  assert.match(byokRes.stdout, /ALL 37 C0X PROVIDERS/);
  assert.match(byokRes.stdout, /better-digital-shop/);
  assert.match(byokRes.stdout, /sand-ai/);
  assert.match(byokRes.stdout, /env:OPENROUTER_API_KEY/);
  assert.ok(!byokRes.stdout.includes("e2etestkey"), "raw env secret must never appear in byok output");

  const byokCsvRes = run(["byok", "--csv"]);
  assert.equal(byokCsvRes.status, 0, byokCsvRes.stderr);
  assert.equal(byokCsvRes.stdout.trim().split("\n").length, 38);

  const doctorRes = run(["doctor", "--no-color", "--width", "100"]);
  assert.equal(doctorRes.status, 0, doctorRes.stderr);
  assert.match(doctorRes.stdout, /ALL 37 BYOK PROVIDER BINDINGS/);
  assert.match(doctorRes.stdout, /LOCAL CODING CLIs/);
  assert.ok(!doctorRes.stdout.includes("e2etestkey"), "raw env secret must never appear in doctor output");

  const watchRes = run(["watch", "--once", "--no-color", "--width", "80"]);
  assert.equal(watchRes.status, 0, watchRes.stderr);
  assert.match(watchRes.stdout, /WATCH #1/);
});
