import { createClient } from "@supabase/supabase-js";

// Public, read-only client for the leaderboard/profile pages. RLS allows anon SELECT
// only; all writes go through the ingest edge function (service role). Never ship the
// service-role key to the browser.
export function supabaseServer() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error("Supabase env missing: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY");
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

// Reader for the usage tables: vibetracker_submissions and its vibetracker_submission_* children.
// Server code only.
//
// Those tables hold every viber's dollar totals. What a viewer may see of them is decided on this
// server (lib/profile-visibility, lib/leaderboard-data), so the server reads them with the service
// key when it has one. The pages then do not depend on anonymous access to those tables, and the
// database can close it; with the public anon key anyone could read the totals directly.
//
// Every select policy on these tables is `using (true)` (checked 2026-11-27), so this reader sees
// exactly the rows the anon key sees. Do not use it for a table whose policy restricts rows: the
// service key would bypass that policy. Without the key (a local run, a preview) it reads as anon.
// The service key, or null. A value containing "*" is the masked placeholder the Netlify CLI
// puts into local builds for a secret variable (found 2026-11-27); it is not a key.
function serviceKey(): string | null {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return key && !key.includes("*") ? key : null;
}

export function supabaseUsageReader() {
  if (typeof window !== "undefined") throw new Error("supabaseUsageReader is server-only");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = serviceKey();
  if (!url || !key) return supabaseServer();
  return createClient(url, key, { auth: { persistSession: false } });
}

// Which key the usage reader has on this server: "server" (the service key) or "anon" (fallback).
// The profile root carries it as data-vu-reader, so a deploy can be checked from outside before
// the database closes anonymous access: a page that says "anon" would go empty the moment it does.
export function usageReaderKind(): "server" | "anon" {
  return process.env.NEXT_PUBLIC_SUPABASE_URL && serviceKey() ? "server" : "anon";
}
