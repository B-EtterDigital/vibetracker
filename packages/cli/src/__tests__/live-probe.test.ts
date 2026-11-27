import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectByokKeyBindings } from "../adapters/index.ts";
import { probeSingleProvider, runLiveProbes, type ProbeFetch } from "../live/index.ts";
import { getByokProvider } from "../registry/index.ts";
import { renderLiveProbeCsv, renderLiveProbeReport } from "../render/index.ts";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("live probe handles OK, UNAUTHORIZED, TIMEOUT, RATE_LIMITED, and NO_LIVE_API with strictly read-only GET", async () => {
  const methodsSeen: string[] = [];
  const urlsSeen: string[] = [];
  let groqCalls = 0;

  const mockFetch: ProbeFetch = async (url, init) => {
    methodsSeen.push(init?.method ?? "UNSET");
    urlsSeen.push(url);
    assert.equal(init?.redirect, "manual", "probes must never follow redirects with auth headers");

    if (url.includes("openrouter.ai")) {
      return jsonResp({ data: { total_credits: 100, total_usage: 57.25 } }, 200);
    }
    if (url.includes("deepseek.com")) {
      return jsonResp({ is_available: true, balance_infos: [{ currency: "USD", total_balance: "18.50" }] }, 200);
    }
    if (url.includes("elevenlabs.io")) {
      return jsonResp({ character_count: 12000, character_limit: 100000, tier: "creator" }, 200);
    }
    if (url.includes("sunoapi.org")) {
      return jsonResp({ code: 200, msg: "success", data: 340 }, 200);
    }
    if (url.includes("mureka.ai")) {
      return jsonResp({ balance: 1525 }, 200);
    }
    if (url.includes("vectorizer.ai")) {
      return jsonResp({ subscriptionPlan: "standard", credits: 42 }, 200);
    }
    if (url.includes("api.kie.ai")) {
      return jsonResp({}, 401);
    }
    if (url.includes("api.meshy.ai")) {
      return jsonResp({}, 429);
    }
    if (url.includes("api.bfl.ai")) {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("The operation was aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    }
    if (url.includes("groq")) {
      groqCalls++;
    }
    return jsonResp({}, 500);
  };

  const env: Record<string, string> = {
    OPENROUTER_API_KEY: "sk-or-v1-testtoken111111111111111111",
    DEEPSEEK_API_KEY: "sk-deepseek-testtoken22222222222222",
    ELEVENLABS_API_KEY: "sk_eleven_testtoken333333333333333",
    SUNOAPI_ORG_API_KEY: "suno_testtoken4444444444444444444",
    MUREKA_API_KEY: "mureka_testtoken55555555555555555",
    VECTORIZER_API_ID: "vec_id_6666",
    VECTORIZER_API_SECRET: "vec_secret_77777777777777777777",
    KIE_API_KEY: "kie_badtoken888888888888888888888",
    MESHY_API_KEY: "msy_ratelimited99999999999999999",
    BFL_API_KEY: "bfl_slowtoken0000000000000000000",
    GROQ_API_KEY: "gsk_noliveapi1234567890123456789",
  };

  const bindings = inspectByokKeyBindings({ env });
  const summary = await runLiveProbes({
    env,
    bindings,
    fetchImpl: mockFetch,
    timeoutMs: 300,
    concurrency: 4,
  });

  assert.equal(summary.readOnly, true);
  assert.ok(methodsSeen.every((m) => m === "GET"), "every outbound live probe must be GET");
  assert.equal(groqCalls, 0, "NO_LIVE_API providers must make zero network calls");

  const byId = new Map(summary.results.map((r) => [r.providerId, r]));
  assert.equal(byId.get("openrouter")?.status, "OK");
  assert.equal(byId.get("openrouter")?.remainingUsd, 42.75);
  assert.equal(byId.get("deepseek")?.status, "OK");
  assert.equal(byId.get("deepseek")?.remainingUsd, 18.5);
  assert.equal(byId.get("elevenlabs")?.status, "OK");
  assert.equal(byId.get("elevenlabs")?.quotaLimit, 100000);
  assert.equal(byId.get("sunoapi-org")?.status, "OK");
  assert.equal(byId.get("sunoapi-org")?.remainingCredits, 340);
  assert.equal(byId.get("mureka")?.status, "OK");
  assert.equal(byId.get("mureka")?.remainingUsd, 15.25);
  assert.equal(byId.get("vectorizer")?.status, "OK");
  assert.equal(byId.get("vectorizer")?.remainingCredits, 42);
  assert.equal(byId.get("kie")?.status, "UNAUTHORIZED");
  assert.equal(byId.get("meshy")?.status, "RATE_LIMITED");
  assert.equal(byId.get("bfl")?.status, "TIMEOUT");
  assert.equal(byId.get("groq")?.status, "NO_LIVE_API");

  assert.equal(summary.counts.ok, 6);
  assert.equal(summary.counts.unauthorized, 1);
  assert.equal(summary.counts.rateLimited, 1);
  assert.equal(summary.counts.timeout, 1);
  assert.equal(summary.counts.noLiveApi, 1);
});

test("raw secret values NEVER leak in probe results, error messages, JSON, CSV, or rendered terminal output", async () => {
  const sentinelOpenRouter = "sk-or-v1-SENTINEL_TOPSECRET_ALPHA_9988776655";
  const sentinelVecId = "vkid_SENTINEL_BETA_1234";
  const sentinelVecSecret = "vksec_SENTINEL_GAMMA_5544332211";
  const basicEncoded = Buffer.from(`${sentinelVecId}:${sentinelVecSecret}`, "utf8").toString("base64");

  const leakyFetch: ProbeFetch = async (url) => {
    if (url.includes("openrouter.ai")) {
      // Simulate an upstream server that echoes the secret back inside a 500 body!
      return new Response(`Upstream rejected Bearer ${sentinelOpenRouter} for url ${encodeURIComponent(sentinelOpenRouter)}`, {
        status: 500,
        statusText: "Internal Server Error",
      });
    }
    // Simulate a network stack error echoing a Basic auth token!
    throw new Error(`socket failed with Authorization: Basic ${basicEncoded} and secret ${sentinelVecSecret}`);
  };

  const env = {
    OPENROUTER_API_KEY: sentinelOpenRouter,
    VECTORIZER_API_ID: sentinelVecId,
    VECTORIZER_API_SECRET: sentinelVecSecret,
  };
  const providers = [getByokProvider("openrouter")!, getByokProvider("vectorizer")!];
  const summary = await runLiveProbes({
    providers,
    bindings: inspectByokKeyBindings({ env }),
    env,
    fetchImpl: leakyFetch,
    timeoutMs: 1000,
  });

  const singleErr = await probeSingleProvider(providers[0], { env, fetchImpl: leakyFetch });
  const jsonOut = JSON.stringify({ summary, singleErr });
  const textOut = renderLiveProbeReport(summary, { width: 100, noColor: true });
  const csvOut = renderLiveProbeCsv(summary.results);
  const combined = `${jsonOut}\n${textOut}\n${csvOut}`;

  for (const forbidden of [sentinelOpenRouter, encodeURIComponent(sentinelOpenRouter), sentinelVecSecret, basicEncoded]) {
    assert.ok(!combined.includes(forbidden), `SECRET LEAK DETECTED: ${forbidden.slice(0, 12)}...`);
  }
  assert.match(singleErr.detail, /\[REDACTED\]/);
});
