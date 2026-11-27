import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { supabaseServer, supabaseUsageReader, usageReaderKind } from "../supabase.ts";

// The usage tables (vibetracker_submissions and its children) carry every viber's totals. The
// server reads them with the service key so the database can close anonymous access to them.

const keyOf = (client: unknown) => (client as { supabaseKey?: string }).supabaseKey;

function withEnv(env: Record<string, string | undefined>, run: () => void) {
  const before: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(env)) {
    before[name] = process.env[name];
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  try { run(); } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}

test("the usage reader uses the service key when the server has one, and the anon key otherwise", () => {
  withEnv({ NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-key" }, () => {
    assert.equal(keyOf(supabaseUsageReader()), "service-key");
    assert.equal(usageReaderKind(), "server");
    assert.equal(keyOf(supabaseServer()), "anon-key", "the public reader never takes the service key");
  });
  withEnv({ NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: undefined }, () => {
    assert.equal(keyOf(supabaseUsageReader()), "anon-key");
    assert.equal(usageReaderKind(), "anon", "the page says so, and a deploy check can see it");
  });
});

test("the masked placeholder a local Netlify build carries is not taken for a key", () => {
  withEnv({ NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "****************J_WY" }, () => {
    assert.equal(keyOf(supabaseUsageReader()), "anon-key");
    assert.equal(usageReaderKind(), "anon");
  });
});

test("the usage reader refuses to run in a browser", () => {
  withEnv({ NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-key" }, () => {
    const scope = globalThis as { window?: unknown };
    scope.window = {};
    try { assert.throws(() => supabaseUsageReader(), /server-only/); } finally { delete scope.window; }
  });
});

test("every read of a usage table goes through the usage reader, and it is used for nothing else", () => {
  const sources = ["lib/data.ts", "lib/leaderboard-data.ts", "lib/ticker-facts.ts"]
    .map((file) => readFileSync(`packages/web/src/${file}`, "utf8"));
  for (const source of sources) {
    // no usage table is reached from the anon reader, directly or through a kept `sb`
    assert.doesNotMatch(source, /supabaseServer\(\)\s*\.from\("vibetracker_submission/);
    const readers = [...source.matchAll(/supabaseUsageReader\(\)\s*\.from\("([a-z_]+)"\)/g)].map((match) => match[1]);
    for (const table of readers) assert.match(table, /^vibetracker_submission/, `${table} is not a usage table`);
  }
  const data = sources[0];
  assert.match(data, /const sb = supabaseUsageReader\(\);\s*\n\s*let q = sb\.from\("vibetracker_submissions"\)/);
  assert.doesNotMatch(data, /vibetracker_leaderboard_(self_reported|attested)/, "the view reader is gone");
  // The service key is never named with the public prefix that ships to browsers.
  assert.doesNotMatch(readFileSync("packages/web/src/lib/supabase.ts", "utf8"), /NEXT_PUBLIC_SUPABASE_SERVICE/);
});
