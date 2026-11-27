// Save an imported history to the signed-in viber's own profile, or remove it.
//
//   POST { source: "viberank", input: "<link or handle>" }
//   POST { source: "ccusage", text: "<the cc.json text>" }
//   POST { source: "viberank" | "ccusage", action: "remove" }
//
// The server parses the input itself; no number from the browser is trusted. A Viberank history
// is accepted only for the viber whose verified GitHub login the profile carries. Saving replaces
// that viber's earlier import from the same source.

import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { createConsoleTelemetry } from "../../../../../../core/src/telemetry";
import { parseCcusageExport } from "../../../../../../core/src/import/ccusage.ts";
import { storedImportRows } from "../../../../../../core/src/import/records.ts";
import { parseViberankProfile, viberankHandleFrom, viberankProfileUrl } from "../../../../../../core/src/import/viberank.ts";
import { MAX_INPUT_CHARS, type ImportResult, type ImportSourceId } from "../../../../../../core/src/import/types.ts";
import { importStoreMissing } from "../../../../lib/identity-imports";
import { lookupImportOwner, ownsViberankHandle } from "../../../../lib/import-owner";
import { supabaseAdmin } from "../../../../lib/supabase-admin";
import { t } from "../../../../lib/i18n";

export const runtime = "nodejs";

const telemetry = createConsoleTelemetry();
const noStore = { "cache-control": "private, no-store, max-age=0" };

export type SaveAnswer =
  | { ok: true; action: "saved"; source: ImportSourceId; days: number; rows: number; profile: string }
  | { ok: true; action: "removed"; source: ImportSourceId; profile: string }
  | { ok: false; code: string; message: string };

const reply = (answer: SaveAnswer, status: number) => NextResponse.json(answer, { status, headers: noStore });

const MESSAGES: Record<string, () => string> = {
  signed_out: () => t("import.save.signedOut", "Sign in first. Saving goes to your own profile only."),
  no_github_identity: () => t("import.save.noGithub", "Link your GitHub account on the account page first. Your profile is tied to it."),
  identity_read_failed: () => t("import.save.identityFailed", "We could not read your account just now. Nothing was saved. Try again in a minute."),
};

async function viberankHistory(input: unknown): Promise<{ handle: string | null; result: ImportResult | null }> {
  const handle = viberankHandleFrom(typeof input === "string" ? input : "");
  if (!handle) return { handle: null, result: null };
  const response = await fetch(viberankProfileUrl(handle), {
    headers: { "user-agent": "VibeUsage import (+https://vibeusage.c0vibe.app/import)" },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  if (response.status >= 500) throw new Error(`viberank answered ${response.status}`);
  return { handle, result: parseViberankProfile(await response.text(), handle) };
}

export async function POST(request: Request) {
  let body: { source?: unknown; input?: unknown; text?: unknown; action?: unknown } = {};
  try {
    body = await request.json();
  } catch (error) {
    telemetry.addBreadcrumb("import.save.bad-body", { area: "web.import.save", message: error instanceof Error ? error.message : String(error) }, "info");
  }
  const source = body.source === "viberank" || body.source === "ccusage" ? body.source : null;
  if (!source) return reply({ ok: false, code: "bad_source", message: t("import.save.badSource", "Choose Viberank or a ccusage file.") }, 400);

  const admin = supabaseAdmin();
  const lookup = await lookupImportOwner(admin, request.headers.get("authorization"));
  if (!lookup.ok) {
    if (lookup.status === 500) telemetry.captureError(new Error(lookup.code), { area: "web.import.save.owner", severity: "error" });
    return reply({ ok: false, code: lookup.code, message: (MESSAGES[lookup.code] ?? MESSAGES.identity_read_failed)() }, lookup.status);
  }
  const { owner } = lookup;
  const profile = `/u/${encodeURIComponent(owner.handle)}`;

  if (body.action === "remove") {
    const { error } = await admin.rpc("vibetracker_replace_identity_import", { p_identity_id: owner.identityId, p_source: source, p_ref: null, p_rows: [] });
    if (error) return storeFailure(error, "remove");
    revalidateTag("vibeusage-profile", "max");
    return reply({ ok: true, action: "removed", source, profile }, 200);
  }

  let result: ImportResult | null = null;
  if (source === "viberank") {
    let handle: string | null = null;
    try {
      ({ handle, result } = await viberankHistory(body.input));
    } catch (error) {
      telemetry.captureError(error, { area: "web.import.save.fetch", severity: "warn", source });
      return reply({ ok: false, code: "unreachable", message: t("import.viberank.unreachable", "Viberank did not answer in time. Nothing was imported. Try again in a minute.") }, 502);
    }
    if (!handle) return reply({ ok: false, code: "not_this_source", message: t("import.viberank.badInput", "Paste a Viberank profile link like https://www.viberank.app/profile/your-handle, or just the handle.") }, 400);
    if (!ownsViberankHandle(owner, handle)) {
      return reply({ ok: false, code: "not_your_profile", message: t("import.save.notYours", "That Viberank profile belongs to @{handle}. You can only save your own: @{login}.", { handle, login: owner.login }) }, 403);
    }
  } else {
    const text = typeof body.text === "string" ? body.text : "";
    if (text.length > MAX_INPUT_CHARS) return reply({ ok: false, code: "too_large", message: t("import.ccusage.tooLarge", "That file is over 8 MB, too large for a ccusage daily export.") }, 413);
    result = parseCcusageExport(text);
  }
  if (!result || !result.ok) {
    return reply({ ok: false, code: result?.code ?? "not_this_source", message: result?.message ?? t("import.save.unreadable", "That could not be read. Nothing was saved.") }, 422);
  }

  const rows = storedImportRows(result.history);
  const { data, error } = await admin.rpc("vibetracker_replace_identity_import", {
    p_identity_id: owner.identityId,
    p_source: source,
    p_ref: result.history.ref,
    p_rows: rows,
  });
  if (error) return storeFailure(error, "save");
  revalidateTag("vibeusage-profile", "max");
  return reply({ ok: true, action: "saved", source, days: result.history.days.length, rows: Number(data ?? rows.length), profile }, 200);
}

function storeFailure(error: { code?: string; message: string }, step: "save" | "remove") {
  if (importStoreMissing(error)) {
    return reply({ ok: false, code: "not_available", message: t("import.save.notAvailable", "Saving opens as soon as a database update is applied. Nothing was saved; the preview stays yours.") }, 503);
  }
  telemetry.captureError(new Error(error.message), { area: `web.import.${step}.store`, severity: "error", code: error.code ?? "unknown" });
  return reply({ ok: false, code: "store_failed", message: t("import.save.failed", "Saving failed on our side. Nothing was changed. Try again in a minute.") }, 500);
}
