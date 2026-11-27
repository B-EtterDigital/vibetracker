import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BYOK_PROVIDERS,
  LOCAL_CLIS,
  canonicalProviderId,
  classifyDashboardCategory,
  detectLocalClis,
  estimateByokCost,
  getByokProvider,
  getByokProvidersByCategory,
  resolveByokProviderId,
} from "../registry/index.ts";

const EXPECTED_CHAT = [
  "openai", "anthropic", "gemini", "openrouter", "xai", "deepseek",
  "together", "fireworks", "mistral", "perplexity", "cerebras",
] as const;

const EXPECTED_MEDIA = [
  "fal", "recraft", "kie", "byteplus", "higgsfield", "sand-ai", "runway",
  "luma", "kling", "wavespeed", "bfl", "runware", "replicate", "ideogram",
  "meshy", "tripo",
] as const;

const EXPECTED_AUDIO = [
  "groq", "cohere", "huggingface", "elevenlabs", "fish-audio",
  "sunoapi-org", "sonauto", "mureka",
] as const;

const EXPECTED_UTILITY = [
  "vectorizer", "better-digital-shop",
] as const;

test("Universal BYOK registry contains all 37 C0X providers with zero duplicates", () => {
  assert.equal(BYOK_PROVIDERS.length, 37);

  const ids = BYOK_PROVIDERS.map((p) => p.id);
  assert.equal(new Set(ids).size, 37, "provider IDs must be unique");

  assert.deepEqual(getByokProvidersByCategory("chat").map((p) => p.id), [...EXPECTED_CHAT]);
  assert.deepEqual(getByokProvidersByCategory("media").map((p) => p.id), [...EXPECTED_MEDIA]);
  assert.deepEqual(getByokProvidersByCategory("audio").map((p) => p.id), [...EXPECTED_AUDIO]);
  assert.deepEqual(getByokProvidersByCategory("utility").map((p) => p.id), [...EXPECTED_UTILITY]);

  for (const spec of BYOK_PROVIDERS) {
    assert.ok(spec.name.trim().length > 0, `${spec.id} missing name`);
    assert.ok(spec.envVars.length > 0, `${spec.id} missing envVars`);
    for (const envName of spec.envVars) {
      assert.match(envName, /^[A-Z][A-Z0-9_]+$/, `invalid env var name ${envName} on ${spec.id}`);
    }
    assert.ok(spec.c0vibeStorageKeys.length > 0, `${spec.id} missing c0vibeStorageKeys`);
    assert.ok(spec.aliases.includes(spec.id), `${spec.id} should include canonical id in aliases`);
    if (spec.liveProbe.supported) {
      assert.equal(spec.liveProbe.method, "GET", `${spec.id} live probe must be read-only GET`);
      assert.match(spec.liveProbe.endpoint ?? "", /^https:\/\//, `${spec.id} live probe must use HTTPS`);
      assert.ok(spec.liveProbe.responseKind, `${spec.id} missing responseKind`);
    } else {
      assert.equal(spec.liveProbe.mode, "none", `${spec.id} unsupported probe must use mode=none`);
      assert.match(spec.liveProbe.note, /local ledger/i, `${spec.id} must explain local ledger tracking`);
    }
  }
});

test("alias resolution normalizes legacy VibeTRACKER and C0VIBE provider IDs cleanly", () => {
  assert.equal(resolveByokProviderId("falai"), "fal");
  assert.equal(resolveByokProviderId("fal-ai"), "fal");
  assert.equal(resolveByokProviderId("sunoapi"), "sunoapi-org");
  assert.equal(resolveByokProviderId("black-forest-labs"), "bfl");
  assert.equal(resolveByokProviderId("groq-whisper"), "groq");
  assert.equal(resolveByokProviderId("realtime-openai"), "openai");
  assert.equal(resolveByokProviderId("doubao"), "byteplus");
  assert.equal(resolveByokProviderId("magi-2"), "sand-ai");
  assert.equal(resolveByokProviderId("tripo3d"), "tripo");
  assert.equal(getByokProvider("FALAI")?.id, "fal");

  assert.equal(canonicalProviderId("codex-cli"), "codex");
  assert.equal(canonicalProviderId("claude"), "claude-code");
  assert.equal(canonicalProviderId("falai"), "fal");
  assert.equal(classifyDashboardCategory("claude-code", "coding"), "cli");
  assert.equal(classifyDashboardCategory("fal", "image"), "media");
  assert.equal(classifyDashboardCategory("elevenlabs", "audio"), "audio");
  assert.equal(classifyDashboardCategory("vectorizer", "image"), "utility");
  assert.equal(classifyDashboardCategory("openrouter", "llm"), "chat");
});

test("estimateByokCost preserves exact ledger costs and never fabricates unknown prices", () => {
  const exact = estimateByokCost({
    providerId: "openrouter",
    quantity: 1,
    rawAmount: 5000,
    rawUnit: "tokens",
    explicitUsd: 0.42,
    source: "ledger",
  });
  assert.deepEqual(exact, { usd: 0.42, basis: "ledger-exact" });

  const refEst = estimateByokCost({
    providerId: "higgsfield",
    quantity: 100,
    rawAmount: 100,
    rawUnit: "credits",
  });
  assert.deepEqual(refEst, { usd: 5, basis: "est" });

  const unpriced = estimateByokCost({
    providerId: "sand-ai",
    quantity: 1,
    rawAmount: 10,
    rawUnit: "seconds",
  });
  assert.deepEqual(unpriced, { basis: "unpriced" });
});

test("detectLocalClis discovers local CLI logs and binaries without mutating disk", () => {
  assert.ok(LOCAL_CLIS.length >= 12);
  const root = mkdtempSync(join(tmpdir(), "vt-cli-detect-"));
  const binDir = join(root, "bin");
  mkdirSync(join(root, ".claude", "projects"), { recursive: true });
  mkdirSync(join(root, ".codex", "sessions"), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, "aider"), "#!/bin/sh\n", "utf8");

  const detected = detectLocalClis({ homeDir: root, pathEnv: binDir });
  const claude = detected.find((d) => d.id === "claude-code");
  const codex = detected.find((d) => d.id === "codex");
  const aider = detected.find((d) => d.id === "aider");
  const windsurf = detected.find((d) => d.id === "windsurf");

  assert.equal(claude?.logsPresent, true);
  assert.equal(codex?.logsPresent, true);
  assert.equal(aider?.binaryPresent, true);
  assert.equal(aider?.logsPresent, false);
  assert.equal(windsurf?.logsPresent, false);
  assert.equal(windsurf?.binaryPresent, false);
});
