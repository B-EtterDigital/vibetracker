// Zero-leak BYOK key binding inspector & internal live-probe credential resolver.
// Status objects NEVER contain raw secret strings — only source tags and masked labels.

import type { ProviderCreds } from "../../../adapters/src/index.ts";
import { BYOK_PROVIDERS, type ByokProviderSpec } from "../registry/index.ts";

export type KeyDetectionSource = "env" | "vibetracker" | "c0vibe" | "c0vibe-ledger" | "not-set";

export interface ByokKeyBinding {
  readonly providerId: string;
  readonly configured: boolean;
  readonly source: KeyDetectionSource;
  /** Safe masked status tag, e.g. "configured (env:OPENAI_API_KEY)", "configured (c0vibe)", "not-set". */
  readonly maskedLabel: string;
  readonly matchedEnvVar?: string;
  readonly hasAdminKey: boolean;
  readonly hasSecondaryCredential: boolean;
  readonly liveProbeReady: boolean;
  readonly liveProbeReason: string;
}

export interface InspectKeyBindingsInput {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly c0vibeConfiguredIds?: ReadonlySet<string>;
  readonly c0vibeLedgerProviderIds?: ReadonlySet<string>;
  readonly vtConfiguredIds?: ReadonlySet<string>;
  readonly vtCredsLookup?: (providerId: string) => ProviderCreds | undefined;
}

function firstNonEmptyEnv(
  names: readonly string[] | undefined,
  env: Readonly<Record<string, string | undefined>>,
): { name: string; value: string } | undefined {
  if (!names) return undefined;
  for (const name of names) {
    const val = env[name]?.trim();
    if (val) return { name, value: val };
  }
  return undefined;
}

function vtCredValue(creds: ProviderCreds | undefined): string | undefined {
  if (!creds) return undefined;
  const raw = creds.adminKey ?? creds.apiKey ?? creds.token ?? creds.key ?? creds.accessKey;
  return raw && raw.trim() ? raw.trim() : undefined;
}

function vtHasAdmin(creds: ProviderCreds | undefined): boolean {
  return Boolean(creds?.adminKey?.trim());
}

/** Map canonical BYOK id to legacy VibeTRACKER config id where they differ. */
export function toLegacyVtProviderId(byokId: string): string {
  if (byokId === "fal") return "falai";
  if (byokId === "sunoapi-org") return "sunoapi";
  if (byokId === "bfl") return "black-forest-labs";
  return byokId;
}

export function inspectByokKeyBindings(input: InspectKeyBindingsInput = {}): Map<string, ByokKeyBinding> {
  const env = input.env ?? process.env;
  const c0vibeConfigured = input.c0vibeConfiguredIds ?? new Set<string>();
  const c0vibeLedger = input.c0vibeLedgerProviderIds ?? new Set<string>();
  const vtConfigured = input.vtConfiguredIds ?? new Set<string>();
  const map = new Map<string, ByokKeyBinding>();

  for (const spec of BYOK_PROVIDERS) {
    const envMatch = firstNonEmptyEnv(spec.envVars, env);
    const adminEnvMatch = firstNonEmptyEnv(spec.liveProbe.adminEnvVars, env);
    const secondaryEnvMatch = firstNonEmptyEnv(spec.secondaryEnvVars, env);

    const legacyId = toLegacyVtProviderId(spec.id);
    const vtCreds = input.vtCredsLookup
      ? (input.vtCredsLookup(spec.id) ?? input.vtCredsLookup(legacyId))
      : undefined;
    const hasVtCred = Boolean(vtCredValue(vtCreds)) || vtConfigured.has(spec.id) || vtConfigured.has(legacyId);
    const hasC0VibeKey = c0vibeConfigured.has(spec.id);
    const hasC0VibeLedger = c0vibeLedger.has(spec.id);

    const hasAdminKey = Boolean(
      adminEnvMatch
      || vtHasAdmin(vtCreds)
      || (envMatch?.value.startsWith("sk-admin-"))
      || (envMatch?.value.startsWith("sk-ant-admin")),
    );
    const hasSecondaryCredential = Boolean(secondaryEnvMatch || vtCreds?.secretKey);

    let source: KeyDetectionSource = "not-set";
    let maskedLabel = "not-set";
    let configured = false;

    if (envMatch) {
      source = "env";
      configured = true;
      maskedLabel = `configured (env:${envMatch.name})`;
    } else if (hasVtCred) {
      source = "vibetracker";
      configured = true;
      maskedLabel = "configured (vt-keyring)";
    } else if (hasC0VibeKey) {
      source = "c0vibe";
      configured = true;
      maskedLabel = "configured (c0vibe)";
    } else if (hasC0VibeLedger) {
      source = "c0vibe-ledger";
      configured = false;
      maskedLabel = "tracked (c0vibe-ledger)";
    }

    const canProbeLiveSecret = Boolean(envMatch || vtCredValue(vtCreds));
    let liveProbeReady = false;
    let liveProbeReason = spec.liveProbe.note;

    if (!spec.liveProbe.supported) {
      liveProbeReady = false;
      liveProbeReason = spec.liveProbe.note;
    } else if (!canProbeLiveSecret) {
      liveProbeReady = false;
      liveProbeReason = hasC0VibeKey
        ? "key stored encrypted in C0VIBE vault — export env var to live-probe"
        : `set ${spec.envVars[0]} to probe live`;
    } else if (spec.liveProbe.authScheme === "basic-pair" && !hasSecondaryCredential && !(envMatch?.value.includes(":"))) {
      liveProbeReady = false;
      liveProbeReason = `set ${spec.secondaryEnvVars?.[0] ?? "secondary secret"} for HTTP Basic probe`;
    } else {
      liveProbeReady = true;
      liveProbeReason = spec.liveProbe.requiresAdminKey && !hasAdminKey
        ? `${spec.liveProbe.note}`
        : `ready (${spec.liveProbe.mode})`;
    }

    map.set(spec.id, {
      providerId: spec.id,
      configured,
      source,
      maskedLabel,
      ...(envMatch ? { matchedEnvVar: envMatch.name } : {}),
      hasAdminKey,
      hasSecondaryCredential,
      liveProbeReady,
      liveProbeReason,
    });
  }

  return map;
}

export interface ResolvedProbeSecret {
  readonly primary: string;
  readonly secondary?: string;
  readonly sourceLabel: string;
}

/**
 * Internal-only secret resolver for the opt-in live probe.
 * Secrets are placed directly into outbound read-only GET headers and NEVER serialized or logged.
 */
export function resolveLiveProbeSecret(
  spec: ByokProviderSpec,
  env: Readonly<Record<string, string | undefined>> = process.env,
  vtCredsLookup?: (providerId: string) => ProviderCreds | undefined,
): ResolvedProbeSecret | undefined {
  // Prefer explicit admin key env var when the provider's probe uses an admin endpoint.
  const adminEnv = firstNonEmptyEnv(spec.liveProbe.adminEnvVars, env);
  if (adminEnv) {
    const secondary = firstNonEmptyEnv(spec.secondaryEnvVars, env)?.value;
    return {
      primary: adminEnv.value,
      ...(secondary ? { secondary } : {}),
      sourceLabel: `env:${adminEnv.name}`,
    };
  }

  const envMatch = firstNonEmptyEnv(spec.envVars, env);
  if (envMatch) {
    const secondary = firstNonEmptyEnv(spec.secondaryEnvVars, env)?.value;
    return {
      primary: envMatch.value,
      ...(secondary ? { secondary } : {}),
      sourceLabel: `env:${envMatch.name}`,
    };
  }

  if (vtCredsLookup) {
    const legacyId = toLegacyVtProviderId(spec.id);
    const creds = vtCredsLookup(spec.id) ?? vtCredsLookup(legacyId);
    const primary = vtCredValue(creds);
    if (primary) {
      const secondary = creds?.secretKey?.trim() || undefined;
      return {
        primary,
        ...(secondary ? { secondary } : {}),
        sourceLabel: "vt-keyring",
      };
    }
  }

  return undefined;
}
