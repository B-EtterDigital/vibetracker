import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  inspectByokKeyBindings,
  loadC0VibeLedger,
  mergeUnifiedLedger,
  parseC0VibeUsageLine,
  parseCostTrackerEntry,
} from "../adapters/index.ts";

test("parseC0VibeUsageLine normalizes Core Agent chat UsageEvent and skips device UI pings", () => {
  const skipped = parseC0VibeUsageLine({
    id: "dev-1",
    at: 1795796817048,
    lane: "act",
    kind: "action",
    provider: "device",
    model: "c0agent",
    tokensIn: 0,
    tokensOut: 0,
    cachedTokensIn: 0,
    costUsd: 0,
    billing: "local",
    durationMs: null,
    ok: true,
    label: "App action",
  });
  assert.equal(skipped, null);

  const chat = parseC0VibeUsageLine({
    id: "evt-chat-1",
    at: 1795000000000,
    lane: "think",
    kind: "chat",
    provider: "openrouter",
    model: "anthropic/claude-sonnet-4",
    tokensIn: 12_000,
    tokensOut: 3_000,
    cachedTokensIn: 8_000,
    costUsd: 0.084,
    billing: "own-key",
    durationMs: 1450,
    ok: true,
    label: "Brain reply",
  });
  assert.ok(chat);
  assert.equal(chat.provider, "openrouter");
  assert.equal(chat.category, "llm");
  assert.equal(chat.unit, "token");
  assert.equal(chat.rawAmount, 15_000);
  assert.deepEqual(chat.tokenUsage, { input: 4_000, output: 3_000, cacheRead: 8_000, cacheCreate: 0 });
  assert.equal(chat.usdEst, 0.084);
  assert.equal(chat.sourceEventId, "c0vibe:evt-chat-1");
});

test("parseC0VibeUsageLine normalizes ByoCreativeUsage media, audio, and 3D records accurately", () => {
  const imageRec = parseC0VibeUsageLine({
    id: "img-1",
    ts: "2026-11-20T12:00:00Z",
    type: "ByoCreativeUsage",
    provider: "fal-ai",
    model: "fal-ai/flux-2-pro",
    operation: "text-to-image",
    images: 4,
    costUsd: 0.22,
    billing: "own-key",
  });
  assert.ok(imageRec);
  assert.equal(imageRec.provider, "fal");
  assert.equal(imageRec.category, "image");
  assert.equal(imageRec.unit, "image");
  assert.equal(imageRec.outputQuantity, 4);
  assert.equal(imageRec.usdEst, 0.22);

  const videoRec = parseC0VibeUsageLine({
    id: "vid-1",
    ts: "2026-11-21T12:00:00Z",
    type: "ByoCreativeUsage",
    provider: "magi-2",
    model: "magi-2-pro",
    operation: "generate_video",
    videoSeconds: 10,
    billing: "own-key",
  });
  assert.ok(videoRec);
  assert.equal(videoRec.provider, "sand-ai");
  assert.equal(videoRec.category, "video");
  assert.equal(videoRec.durationSeconds, 10);
  assert.equal(videoRec.usdEst, undefined, "unknown price must stay unpriced");

  const meshRec = parseC0VibeUsageLine({
    id: "mesh-1",
    ts: "2026-11-22T12:00:00Z",
    type: "ByoCreativeUsage",
    provider: "meshy.ai",
    model: "meshy-5",
    operation: "text-to-3d",
    meshes: 2,
    credits: 40,
    costUsd: 0.8,
    billing: "own-key",
  });
  assert.ok(meshRec);
  assert.equal(meshRec.provider, "meshy");
  assert.equal(meshRec.category, "3d");
  assert.equal(meshRec.rawUnit, "credits");
  assert.equal(meshRec.rawAmount, 40);
  assert.equal(meshRec.usdEst, 0.8);

  const voiceRec = parseC0VibeUsageLine({
    id: "tts-1",
    ts: "2026-11-23T12:00:00Z",
    type: "ByoCreativeUsage",
    provider: "fish.audio",
    model: "speech-1.6",
    operation: "tts",
    characters: 2400,
    costUsd: 0.036,
    billing: "own-key",
  });
  assert.ok(voiceRec);
  assert.equal(voiceRec.provider, "fish-audio");
  assert.equal(voiceRec.category, "audio");
  assert.equal(voiceRec.unit, "character");
  assert.equal(voiceRec.rawAmount, 2400);
});

test("loadC0VibeLedger parses real directory layout and detects vault key names without reading secret values", () => {
  const root = mkdtempSync(join(tmpdir(), "vt-c0vibe-ledger-"));
  mkdirSync(join(root, "core-agent", "usage"), { recursive: true });
  mkdirSync(join(root, "usage"), { recursive: true });
  mkdirSync(join(root, "c0chat-generated-images"), { recursive: true });

  const secretSentinel = "sk-or-v1-DO_NOT_EVER_LEAK_THIS_ENCRYPTED_BLOB_999";

  writeFileSync(
    join(root, "core-agent", "usage", "2026-11.jsonl"),
    [
      JSON.stringify({ id: "skip-1", at: 1795796817048, lane: "act", kind: "action", provider: "device", model: "c0agent", tokensIn: 0, tokensOut: 0, cachedTokensIn: 0, costUsd: 0, billing: "local", durationMs: null, ok: true, label: "App action" }),
      JSON.stringify({ id: "or-1", at: 1795796820000, lane: "think", kind: "chat", provider: "openrouter", model: "openai/gpt-5", tokensIn: 2000, tokensOut: 500, cachedTokensIn: 400, costUsd: 0.05, billing: "own-key", durationMs: 800, ok: true, label: "Chat" }),
      "{corrupt-line",
    ].join("\n") + "\n",
    "utf8",
  );

  writeFileSync(
    join(root, "usage", "creative.jsonl"),
    JSON.stringify({ id: "suno-1", ts: "2026-11-24T10:00:00Z", type: "ByoCreativeUsage", provider: "sunoapi", model: "v4.5", operation: "generate_song", tracks: 2, costUsd: 0.11, billing: "own-key" }) + "\n",
    "utf8",
  );

  writeFileSync(
    join(root, "cost_tracker_data.json"),
    JSON.stringify({
      usageLog: [
        { timestamp: 1795796900000, userId: "u1", model: "whisper-large-v3-turbo", durationMinutes: 0.5, costUSD: 0.003, provider: "groq-whisper", sessionId: "s1" },
      ],
    }),
    "utf8",
  );

  writeFileSync(
    join(root, "c0chat-generated-images", "_generated-images-index.jsonl"),
    [
      JSON.stringify({ id: "img-null", createdAt: "2026-11-24T11:00:00Z", provider: null, model: null, deletedAt: null }),
      JSON.stringify({ id: "img-recraft", createdAt: "2026-11-24T11:05:00Z", provider: "recraft", model: "recraftv3", deletedAt: null }),
    ].join("\n") + "\n",
    "utf8",
  );

  writeFileSync(
    join(root, "secure-credentials.json"),
    JSON.stringify({
      storeVersion: 1,
      credentials: {
        "byok.openrouterApiKey": { ciphertext: secretSentinel },
        "byok.falApiKey": { ciphertext: secretSentinel },
        "byok.groqApiKey": { ciphertext: secretSentinel },
      },
    }),
    "utf8",
  );

  const snapshot = loadC0VibeLedger({ roots: [root] });
  assert.equal(snapshot.records.length, 4);
  assert.deepEqual(
    snapshot.records.map((r) => r.provider).sort(),
    ["groq", "openrouter", "recraft", "sunoapi-org"],
  );
  assert.ok(snapshot.configuredByokIds.has("openrouter"));
  assert.ok(snapshot.configuredByokIds.has("fal"));
  assert.ok(snapshot.configuredByokIds.has("groq"));
  assert.ok(snapshot.warnings.length >= 1, "malformed line should be reported as warning, not silently swallowed");

  // Ensure the secret sentinel NEVER appears anywhere in snapshot or bindings.
  const bindings = inspectByokKeyBindings({
    env: {},
    c0vibeConfiguredIds: snapshot.configuredByokIds,
    c0vibeLedgerProviderIds: new Set(snapshot.records.map((r) => r.provider)),
  });
  assert.equal(bindings.get("openrouter")?.maskedLabel, "configured (c0vibe)");
  assert.equal(bindings.get("recraft")?.maskedLabel, "tracked (c0vibe-ledger)");
  assert.equal(bindings.get("meshy")?.maskedLabel, "not-set");

  const serialized = JSON.stringify({ snapshot: { ...snapshot, configuredByokIds: [...snapshot.configuredByokIds] }, bindings: [...bindings.values()] });
  assert.ok(!serialized.includes(secretSentinel), "vault secret value must NEVER leak");

  // Verify mergeUnifiedLedger deduplicates identical sourceEventIds cleanly.
  const merged = mergeUnifiedLedger(snapshot.records, { roots: [root] });
  assert.equal(merged.records.length, 4);
  assert.equal(merged.dedupedCount, 4);

  const parsedCost = parseCostTrackerEntry(
    { timestamp: 1795796900000, model: "whisper-1", durationMinutes: 2, costUSD: 0.012, provider: "openai" },
    0,
  );
  assert.equal(parsedCost?.durationSeconds, 120);
  assert.equal(parsedCost?.usdEst, 0.012);
});
