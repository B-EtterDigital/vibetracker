// Who is saving an import: the signed-in account's GitHub identity. Server code only.
// Mirrors /api/identity/github/status: an account is tied to its identity directly, or through
// a session alias left by the WorkOS account link.

import type { SupabaseClient } from "@supabase/supabase-js";

export interface ImportOwner {
  identityId: string;
  /** The GitHub login, which is what a Viberank handle is. */
  login: string;
  handle: string;
}

export type OwnerLookup =
  | { ok: true; owner: ImportOwner }
  | { ok: false; status: 401 | 403 | 500; code: string };

type IdentityRow = { id?: unknown; provider_login?: unknown; canonical_handle?: unknown };

function ownerFrom(row: IdentityRow | null): ImportOwner | null {
  if (!row || typeof row.id !== "string" || typeof row.provider_login !== "string") return null;
  return { identityId: row.id, login: row.provider_login, handle: typeof row.canonical_handle === "string" ? row.canonical_handle : row.provider_login };
}

export async function lookupImportOwner(admin: SupabaseClient, authorization: string | null): Promise<OwnerLookup> {
  if (!authorization?.startsWith("Bearer ")) return { ok: false, status: 401, code: "signed_out" };
  const { data: account, error: accountError } = await admin.auth.getUser(authorization.slice(7));
  if (accountError || !account.user?.id) return { ok: false, status: 401, code: "signed_out" };

  const direct = await admin.from("vibetracker_identities")
    .select("id,provider_login,canonical_handle").eq("user_id", account.user.id).eq("provider", "github").maybeSingle();
  if (direct.error) return { ok: false, status: 500, code: "identity_read_failed" };
  const owner = ownerFrom(direct.data as IdentityRow | null);
  if (owner) return { ok: true, owner };

  const alias = await admin.from("vibetracker_identity_session_aliases")
    .select("identity_id").eq("user_id", account.user.id).maybeSingle();
  if (alias.error) return { ok: false, status: 500, code: "identity_read_failed" };
  const identityId = (alias.data as { identity_id?: unknown } | null)?.identity_id;
  if (typeof identityId !== "string") return { ok: false, status: 403, code: "no_github_identity" };
  const viaAlias = await admin.from("vibetracker_identities")
    .select("id,provider_login,canonical_handle").eq("id", identityId).eq("provider", "github").maybeSingle();
  if (viaAlias.error) return { ok: false, status: 500, code: "identity_read_failed" };
  const aliased = ownerFrom(viaAlias.data as IdentityRow | null);
  return aliased ? { ok: true, owner: aliased } : { ok: false, status: 403, code: "no_github_identity" };
}

/** A Viberank profile belongs to the viber whose verified GitHub login it carries. */
export function ownsViberankHandle(owner: ImportOwner, handle: string): boolean {
  return owner.login.toLowerCase() === handle.toLowerCase();
}
