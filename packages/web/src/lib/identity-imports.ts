// Imported history on a profile: loading what an identity saved. Server code only. The merge
// into the profile is lib/import-merge (pure). Imports raise spend and fill days, never
// operations, so they cannot move a rank.

import { IMPORT_SOURCES } from "../../../core/src/import/records.ts";
import type { ImportSourceId } from "../../../core/src/import/types.ts";
import { createConsoleTelemetry } from "../../../core/src/telemetry";
import { mergeImportsIntoProfile, type IdentityImportRow } from "./import-merge";
import { supabaseUsageReader } from "./supabase";

export { mergeImportsIntoProfile, type IdentityImportRow };

const telemetry = createConsoleTelemetry();

/** The store is not installed yet (the migration has not run): no imports, no error. */
export function importStoreMissing(error: { code?: string | null; message?: string | null }): boolean {
  return error.code === "42P01" || error.code === "PGRST205" || error.code === "PGRST202" || error.code === "42883"
    || /does not exist|could not find the (table|function)/i.test(error.message ?? "");
}

export async function loadIdentityImports(identityId: string): Promise<IdentityImportRow[]> {
  const { data, error } = await supabaseUsageReader()
    .from("vibetracker_identity_imports")
    .select("source,ref,day,model,stated_usd")
    .eq("identity_id", identityId)
    .order("day", { ascending: true })
    .limit(40_000);
  if (error) {
    if (!importStoreMissing(error)) {
      telemetry.captureError(new Error(error.message), { area: "web.profile.imports.read", severity: "warn", code: error.code ?? "unknown" });
    }
    return [];
  }
  return (data ?? []).flatMap((row): IdentityImportRow[] => {
    const r = row as { source?: unknown; ref?: unknown; day?: unknown; model?: unknown; stated_usd?: unknown };
    const source = typeof r.source === "string" && r.source in IMPORT_SOURCES ? r.source as ImportSourceId : null;
    const usd = Number(r.stated_usd);
    if (!source || typeof r.day !== "string" || typeof r.model !== "string" || !Number.isFinite(usd) || usd < 0) return [];
    return [{ source, ref: typeof r.ref === "string" ? r.ref : null, day: r.day.slice(0, 10), model: r.model, statedUsd: usd }];
  });
}

