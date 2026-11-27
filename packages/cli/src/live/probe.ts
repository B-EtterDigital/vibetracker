// Opt-in strictly read-only GET live balance/quota/credit probe engine for BYOK providers.
// Design guarantees:
//   - Strictly HTTP GET (never mutates remote state or triggers billable generations).
//   - Redirects set to "manual" so auth headers can never leak across cross-origin redirects.
//   - Bounded concurrency pool + strict per-request timeout (default 4000ms).
//   - Defense-in-depth secret scrubbing: raw keys, URL-encoded keys, Basic auth headers, and
//     regex token patterns are ALWAYS stripped from results, details, and error messages.

import { redactSecrets } from "../../../core/src/security/secrets.ts";
import type { ProviderCreds } from "../../../adapters/src/index.ts";
import { resolveLiveProbeSecret, type ByokKeyBinding } from "../adapters/key-bindings.ts";
import {
  BYOK_PROVIDERS,
  type ByokCategory,
  type ByokProviderSpec,
} from "../registry/index.ts";

export type LiveProbeStatus =
  | "OK"
  | "NO_LIVE_API"
  | "UNAUTHORIZED"
  | "TIMEOUT"
  | "RATE_LIMITED"
  | "ERROR"
  | "NOT_CONFIGURED";

export interface LiveProbeResult {
  readonly providerId: string;
  readonly providerName: string;
  readonly category: ByokCategory;
  readonly status: LiveProbeStatus;
  readonly httpStatus?: number;
  readonly latencyMs: number;
  readonly keySource: string;
  readonly balanceText?: string;
  readonly remainingUsd?: number;
  readonly remainingCredits?: number;
  readonly usedUsd?: number;
  readonly quotaUsed?: number;
  readonly quotaLimit?: number;
  readonly quotaUnit?: string;
  readonly plan?: string;
  readonly detail: string;
}

export interface LiveProbeSummary {
  readonly probedAt: string;
  readonly elapsedMs: number;
  readonly timeoutMs: number;
  readonly concurrency: number;
  readonly readOnly: true;
  readonly counts: {
    readonly total: number;
    readonly ok: number;
    readonly noLiveApi: number;
    readonly unauthorized: number;
    readonly timeout: number;
    readonly rateLimited: number;
    readonly error: number;
    readonly notConfigured: number;
  };
  readonly results: LiveProbeResult[];
}

export type ProbeFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface RunLiveProbesOptions {
  readonly providers?: readonly ByokProviderSpec[];
  readonly bindings?: ReadonlyMap<string, ByokKeyBinding>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly vtCredsLookup?: (providerId: string) => ProviderCreds | undefined;
  readonly fetchImpl?: ProbeFetch;
  readonly timeoutMs?: number;
  readonly concurrency?: number;
  /** When true, include unconfigured providers as NOT_CONFIGURED instead of skipping them. */
  readonly includeUnconfigured?: boolean;
  readonly now?: () => number;
}

const DEFAULT_TIMEOUT_MS = 4_000;
const DEFAULT_CONCURRENCY = 6;
const MAX_RESPONSE_BYTES = 256 * 1024;

/** Scrub every trace of raw secrets, encoded forms, and token patterns before anything is returned. */
export function scrubProbeSecrets(text: string, secrets: readonly string[]): string {
  let out = redactSecrets(text);
  for (const raw of secrets) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length < 4) continue;
    const variants = [
      trimmed,
      encodeURIComponent(trimmed),
      Buffer.from(trimmed, "utf8").toString("base64"),
    ];
    for (const variant of variants) {
      if (variant && out.includes(variant)) {
        out = out.split(variant).join("[REDACTED]");
      }
    }
  }
  return out.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 180);
}

function fmtUsd(value: number): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtNum(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function buildProbeUrl(spec: ByokProviderSpec, nowMs: number): string {
  const endpoint = spec.liveProbe.endpoint ?? "";
  if (spec.liveProbe.responseKind === "openai-costs") {
    const startUnix = Math.floor((nowMs - 30 * 86_400_000) / 1000);
    return `${endpoint}?start_time=${startUnix}&limit=31`;
  }
  if (spec.liveProbe.responseKind === "anthropic-costs") {
    const startIso = new Date(nowMs - 30 * 86_400_000).toISOString();
    const endIso = new Date(nowMs).toISOString();
    return `${endpoint}?starting_at=${encodeURIComponent(startIso)}&ending_at=${encodeURIComponent(endIso)}`;
  }
  return endpoint;
}

function buildAuthHeaders(
  spec: ByokProviderSpec,
  primary: string,
  secondary?: string,
): { headers: Record<string, string>; secrets: string[] } {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(spec.liveProbe.extraHeaders ?? {}),
  };
  const secrets = [primary];
  if (secondary) secrets.push(secondary);

  switch (spec.liveProbe.authScheme) {
    case "bearer":
      headers.Authorization = `Bearer ${primary}`;
      break;
    case "x-api-key":
      headers["x-api-key"] = primary;
      break;
    case "xi-api-key":
      headers["xi-api-key"] = primary;
      break;
    case "key-header":
      headers.Authorization = `Key ${primary}`;
      break;
    case "x-key":
      headers["x-key"] = primary;
      break;
    case "basic-pair": {
      const pair = primary.includes(":") ? primary : `${primary}:${secondary ?? ""}`;
      secrets.push(pair);
      headers.Authorization = `Basic ${Buffer.from(pair, "utf8").toString("base64")}`;
      break;
    }
    case "none":
      break;
  }

  return { headers, secrets };
}

interface ParsedProbePayload {
  readonly status: LiveProbeStatus;
  readonly balanceText?: string;
  readonly remainingUsd?: number;
  readonly remainingCredits?: number;
  readonly usedUsd?: number;
  readonly quotaUsed?: number;
  readonly quotaLimit?: number;
  readonly quotaUnit?: string;
  readonly plan?: string;
  readonly detail: string;
}

function num(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseLiveResponse(spec: ByokProviderSpec, body: unknown): ParsedProbePayload {
  const kind = spec.liveProbe.responseKind;
  const root = obj(body);

  switch (kind) {
    case "openrouter-credits": {
      const data = obj(root.data ?? root);
      const total = num(data.total_credits);
      const used = num(data.total_usage);
      if (total != null && used != null) {
        const remaining = Number(Math.max(0, total - used).toFixed(4));
        return {
          status: "OK",
          remainingUsd: remaining,
          usedUsd: Number(used.toFixed(4)),
          balanceText: `${fmtUsd(remaining)} rem · ${fmtUsd(used)} used`,
          detail: `OpenRouter credits ${fmtUsd(total)} total`,
        };
      }
      return { status: "ERROR", detail: "unexpected OpenRouter credits payload" };
    }

    case "deepseek-balance": {
      const infos = Array.isArray(root.balance_infos) ? root.balance_infos : [];
      const first = obj(infos.find((item) => obj(item).currency === "USD") ?? infos[0]);
      const balance = num(first.total_balance);
      const currency = typeof first.currency === "string" ? first.currency : "USD";
      if (balance != null) {
        return {
          status: "OK",
          ...(currency === "USD" ? { remainingUsd: balance } : {}),
          balanceText: currency === "USD" ? `${fmtUsd(balance)} remaining` : `${fmtNum(balance)} ${currency}`,
          detail: root.is_available === false ? "balance exhausted" : "active balance",
        };
      }
      return { status: "ERROR", detail: "unexpected DeepSeek balance payload" };
    }

    case "elevenlabs-subscription": {
      const used = num(root.character_count);
      const limit = num(root.character_limit);
      const tier = typeof root.tier === "string" ? root.tier : undefined;
      if (used != null && limit != null) {
        const remaining = Math.max(0, limit - used);
        return {
          status: "OK",
          quotaUsed: used,
          quotaLimit: limit,
          quotaUnit: "chars",
          ...(tier ? { plan: tier } : {}),
          balanceText: `${fmtNum(remaining)} / ${fmtNum(limit)} chars left`,
          detail: tier ? `tier ${tier}` : "subscription active",
        };
      }
      return { status: "ERROR", detail: "unexpected ElevenLabs subscription payload" };
    }

    case "openai-costs": {
      const buckets = Array.isArray(root.data) ? root.data : [];
      let total = 0;
      for (const bucket of buckets) {
        const results = Array.isArray(obj(bucket).results) ? (obj(bucket).results as unknown[]) : [];
        for (const row of results) {
          total += num(obj(obj(row).amount).value) ?? 0;
        }
      }
      return {
        status: "OK",
        usedUsd: Number(total.toFixed(4)),
        balanceText: `${fmtUsd(total)} (30d org spend)`,
        detail: `${buckets.length} daily cost bucket(s)`,
      };
    }

    case "anthropic-costs": {
      const buckets = Array.isArray(root.data) ? root.data : [];
      let total = 0;
      for (const bucket of buckets) {
        const results = Array.isArray(obj(bucket).results) ? (obj(bucket).results as unknown[]) : [];
        for (const row of results) {
          total += num(obj(row).amount) ?? 0;
        }
      }
      return {
        status: "OK",
        usedUsd: Number(total.toFixed(4)),
        balanceText: `${fmtUsd(total)} (30d org spend)`,
        detail: `${buckets.length} daily cost bucket(s)`,
      };
    }

    case "fal-billing": {
      const credits = obj(root.credits);
      const bal = num(credits.current_balance);
      if (bal != null) {
        return {
          status: "OK",
          remainingUsd: bal,
          balanceText: `${fmtUsd(bal)} remaining`,
          detail: typeof root.username === "string" ? `account ${root.username}` : "billing active",
        };
      }
      return { status: "ERROR", detail: "unexpected fal billing payload" };
    }

    case "recraft-me": {
      const credits = num(root.credits);
      if (credits != null) {
        return {
          status: "OK",
          remainingCredits: credits,
          balanceText: `${fmtNum(credits)} credits`,
          detail: "Recraft API active",
        };
      }
      return { status: "ERROR", detail: "unexpected Recraft user payload" };
    }

    case "kie-credit":
    case "sunoapi-credit": {
      if (typeof body === "number" && Number.isFinite(body)) {
        return {
          status: "OK",
          remainingCredits: body,
          balanceText: `${fmtNum(body)} credits`,
          detail: "credits balance active",
        };
      }
      const code = num(root.code);
      if (code === 401 || code === 403) {
        return { status: "UNAUTHORIZED", detail: "provider rejected API key" };
      }
      if (code != null && code !== 200) {
        return { status: "ERROR", detail: `provider code ${code}` };
      }
      const credits = num(root.data);
      if (credits != null) {
        return {
          status: "OK",
          remainingCredits: credits,
          balanceText: `${fmtNum(credits)} credits`,
          detail: "credits balance active",
        };
      }
      return { status: "ERROR", detail: "unexpected credit envelope" };
    }

    case "runway-org": {
      const credits = num(root.creditBalance);
      if (credits != null) {
        const usd = Number((credits * 0.01).toFixed(2));
        return {
          status: "OK",
          remainingCredits: credits,
          remainingUsd: usd,
          balanceText: `${fmtNum(credits)} cr (~${fmtUsd(usd)})`,
          detail: "Runway org wallet active",
        };
      }
      return { status: "ERROR", detail: "unexpected Runway organization payload" };
    }

    case "luma-credits": {
      const cents = num(root.credit_balance);
      if (cents != null) {
        const usd = Number((cents / 100).toFixed(2));
        return {
          status: "OK",
          remainingUsd: usd,
          remainingCredits: cents,
          balanceText: `${fmtUsd(usd)} remaining`,
          detail: "Dream Machine credits active",
        };
      }
      return { status: "ERROR", detail: "unexpected Luma credits payload" };
    }

    case "replicate-account": {
      const username = typeof root.username === "string" ? root.username : undefined;
      const acctType = typeof root.type === "string" ? root.type : undefined;
      return {
        status: "OK",
        ...(acctType ? { plan: acctType } : {}),
        balanceText: username ? `active (@${username})` : "key valid",
        detail: "Replicate account verified (spend via predictions)",
      };
    }

    case "meshy-balance": {
      const balance = num(root.balance ?? obj(root.data).balance);
      if (balance != null) {
        return {
          status: "OK",
          remainingCredits: balance,
          balanceText: `${fmtNum(balance)} credits`,
          detail: "Meshy credit wallet active",
        };
      }
      return { status: "ERROR", detail: "unexpected Meshy balance payload" };
    }

    case "tripo-balance": {
      const code = num(root.code);
      if (code != null && code !== 0 && code !== 200) {
        return { status: code === 401 || code === 403 ? "UNAUTHORIZED" : "ERROR", detail: `Tripo code ${code}` };
      }
      const data = obj(root.data ?? root);
      const balance = num(data.balance);
      if (balance != null) {
        return {
          status: "OK",
          remainingCredits: balance,
          balanceText: `${fmtNum(balance)} credits`,
          detail: "Tripo balance active",
        };
      }
      return { status: "ERROR", detail: "unexpected Tripo balance payload" };
    }

    case "fish-credit": {
      const credit = num(root.credit ?? root.balance);
      if (credit != null) {
        return {
          status: "OK",
          remainingUsd: credit,
          balanceText: `${fmtUsd(credit)} remaining`,
          detail: "Fish Audio API wallet active",
        };
      }
      return { status: "ERROR", detail: "unexpected Fish Audio credit payload" };
    }

    case "mureka-billing": {
      const cents = num(root.balance);
      if (cents != null) {
        const usd = Number((cents / 100).toFixed(2));
        return {
          status: "OK",
          remainingUsd: usd,
          balanceText: `${fmtUsd(usd)} remaining`,
          detail: "Mureka billing balance active",
        };
      }
      return { status: "OK", balanceText: "billing key valid", detail: "Mureka billing verified" };
    }

    case "vectorizer-account": {
      const credits = num(root.credits);
      const plan = typeof root.subscriptionPlan === "string" ? root.subscriptionPlan : undefined;
      return {
        status: "OK",
        ...(credits != null ? { remainingCredits: credits } : {}),
        ...(plan ? { plan } : {}),
        balanceText: credits != null ? `${fmtNum(credits)} credits` : "account active",
        detail: plan ? `plan ${plan}` : "Vectorizer account active",
      };
    }

    case "bfl-credits": {
      const credits = num(root.credits);
      if (credits != null) {
        return {
          status: "OK",
          remainingCredits: credits,
          balanceText: `${fmtNum(credits)} credits`,
          detail: "BFL credit balance active",
        };
      }
      return { status: "ERROR", detail: "unexpected BFL credits payload" };
    }

    case "wavespeed-balance": {
      const data = obj(root.data ?? root);
      const balance = num(data.balance);
      if (balance != null) {
        return {
          status: "OK",
          remainingUsd: balance,
          balanceText: `${fmtUsd(balance)} remaining`,
          detail: "WaveSpeed balance active",
        };
      }
      return { status: "ERROR", detail: "unexpected WaveSpeed balance payload" };
    }

    case "huggingface-whoami": {
      const name = typeof root.name === "string" ? root.name : undefined;
      const isPro = root.isPro === true;
      return {
        status: "OK",
        ...(isPro ? { plan: "pro" } : {}),
        balanceText: name ? `active (@${name})` : "token valid",
        detail: isPro ? "Hugging Face Pro token verified" : "Hugging Face token verified",
      };
    }

    default:
      return { status: "NO_LIVE_API", detail: spec.liveProbe.note };
  }
}

export async function probeSingleProvider(
  spec: ByokProviderSpec,
  opts: {
    readonly binding?: ByokKeyBinding;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly vtCredsLookup?: (providerId: string) => ProviderCreds | undefined;
    readonly fetchImpl?: ProbeFetch;
    readonly timeoutMs?: number;
    readonly now?: () => number;
  } = {},
): Promise<LiveProbeResult> {
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = opts.env ?? process.env;
  const secret = resolveLiveProbeSecret(spec, env, opts.vtCredsLookup);
  const keySource = secret?.sourceLabel ?? (opts.binding?.configured ? opts.binding.maskedLabel : "not-set");

  if (!spec.liveProbe.supported || !spec.liveProbe.endpoint) {
    return {
      providerId: spec.id,
      providerName: spec.name,
      category: spec.category,
      status: "NO_LIVE_API",
      latencyMs: 0,
      keySource,
      detail: spec.liveProbe.note,
    };
  }

  if (!secret) {
    const isC0VibeOnly = opts.binding?.source === "c0vibe";
    return {
      providerId: spec.id,
      providerName: spec.name,
      category: spec.category,
      status: "NOT_CONFIGURED",
      latencyMs: 0,
      keySource,
      detail: isC0VibeOnly
        ? "stored encrypted in C0VIBE vault — export env var to live-probe"
        : `not configured (set ${spec.envVars[0]})`,
    };
  }

  if (spec.liveProbe.authScheme === "basic-pair" && !secret.primary.includes(":") && !secret.secondary) {
    return {
      providerId: spec.id,
      providerName: spec.name,
      category: spec.category,
      status: "NOT_CONFIGURED",
      latencyMs: 0,
      keySource,
      detail: `missing ${spec.secondaryEnvVars?.[0] ?? "secondary secret"} for HTTP Basic auth`,
    };
  }

  const fetchImpl = opts.fetchImpl ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const { headers, secrets } = buildAuthHeaders(spec, secret.primary, secret.secondary);
  const url = buildProbeUrl(spec, now());

  const controller = new AbortController();
  const startedAt = now();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      headers,
      signal: controller.signal,
    });
    const latencyMs = Math.max(0, now() - startedAt);

    if (response.status === 401 || response.status === 403) {
      const hint = spec.liveProbe.requiresAdminKey
        ? `HTTP ${response.status} — requires admin-scoped key`
        : `HTTP ${response.status} — unauthorized or insufficient key scope`;
      return {
        providerId: spec.id,
        providerName: spec.name,
        category: spec.category,
        status: "UNAUTHORIZED",
        httpStatus: response.status,
        latencyMs,
        keySource,
        detail: scrubProbeSecrets(hint, secrets),
      };
    }

    if (response.status === 429) {
      return {
        providerId: spec.id,
        providerName: spec.name,
        category: spec.category,
        status: "RATE_LIMITED",
        httpStatus: response.status,
        latencyMs,
        keySource,
        detail: "HTTP 429 — rate limited by provider",
      };
    }

    if (!response.ok) {
      let bodySnippet = "";
      try {
        bodySnippet = (await response.text()).slice(0, 120);
      } catch (readErr) {
        bodySnippet = readErr instanceof Error ? readErr.message : "unreadable error body";
      }
      return {
        providerId: spec.id,
        providerName: spec.name,
        category: spec.category,
        status: "ERROR",
        httpStatus: response.status,
        latencyMs,
        keySource,
        detail: scrubProbeSecrets(`HTTP ${response.status}: ${bodySnippet || response.statusText}`, secrets),
      };
    }

    const rawText = await response.text();
    if (rawText.length > MAX_RESPONSE_BYTES) {
      return {
        providerId: spec.id,
        providerName: spec.name,
        category: spec.category,
        status: "ERROR",
        httpStatus: response.status,
        latencyMs,
        keySource,
        detail: "response exceeded safe 256 KB read limit",
      };
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawText);
    } catch (jsonErr) {
      return {
        providerId: spec.id,
        providerName: spec.name,
        category: spec.category,
        status: "ERROR",
        httpStatus: response.status,
        latencyMs,
        keySource,
        detail: scrubProbeSecrets(`non-JSON response: ${(jsonErr as Error).message}`, secrets),
      };
    }

    const parsed = parseLiveResponse(spec, parsedBody);
    return {
      providerId: spec.id,
      providerName: spec.name,
      category: spec.category,
      status: parsed.status,
      httpStatus: response.status,
      latencyMs,
      keySource,
      ...(parsed.balanceText ? { balanceText: scrubProbeSecrets(parsed.balanceText, secrets) } : {}),
      ...(parsed.remainingUsd != null ? { remainingUsd: parsed.remainingUsd } : {}),
      ...(parsed.remainingCredits != null ? { remainingCredits: parsed.remainingCredits } : {}),
      ...(parsed.usedUsd != null ? { usedUsd: parsed.usedUsd } : {}),
      ...(parsed.quotaUsed != null ? { quotaUsed: parsed.quotaUsed } : {}),
      ...(parsed.quotaLimit != null ? { quotaLimit: parsed.quotaLimit } : {}),
      ...(parsed.quotaUnit ? { quotaUnit: parsed.quotaUnit } : {}),
      ...(parsed.plan ? { plan: scrubProbeSecrets(parsed.plan, secrets) } : {}),
      detail: scrubProbeSecrets(parsed.detail, secrets),
    };
  } catch (err) {
    const latencyMs = Math.max(0, now() - startedAt);
    const isAbort = timedOut
      || (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError"));
    const message = err instanceof Error ? err.message : String(err);
    return {
      providerId: spec.id,
      providerName: spec.name,
      category: spec.category,
      status: isAbort ? "TIMEOUT" : "ERROR",
      latencyMs,
      keySource,
      detail: isAbort
        ? `timed out after ${timeoutMs}ms`
        : scrubProbeSecrets(`network error: ${message}`, secrets),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runLiveProbes(opts: RunLiveProbesOptions = {}): Promise<LiveProbeSummary> {
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const timeoutMs = Math.max(250, Math.min(30_000, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const concurrency = Math.max(1, Math.min(12, opts.concurrency ?? DEFAULT_CONCURRENCY));
  const candidates = opts.providers ?? BYOK_PROVIDERS;
  const env = opts.env ?? process.env;

  const targets = opts.includeUnconfigured
    ? [...candidates]
    : candidates.filter((spec) => {
        const binding = opts.bindings?.get(spec.id);
        if (binding?.configured) return true;
        return Boolean(resolveLiveProbeSecret(spec, env, opts.vtCredsLookup));
      });

  const results: LiveProbeResult[] = new Array(targets.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < targets.length) {
      const idx = cursor++;
      const spec = targets[idx];
      if (!spec) break;
      results[idx] = await probeSingleProvider(spec, {
        binding: opts.bindings?.get(spec.id),
        env,
        vtCredsLookup: opts.vtCredsLookup,
        fetchImpl: opts.fetchImpl,
        timeoutMs,
        now,
      });
    }
  }

  const workerCount = Math.min(concurrency, Math.max(1, targets.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const counts = {
    total: results.length,
    ok: results.filter((r) => r.status === "OK").length,
    noLiveApi: results.filter((r) => r.status === "NO_LIVE_API").length,
    unauthorized: results.filter((r) => r.status === "UNAUTHORIZED").length,
    timeout: results.filter((r) => r.status === "TIMEOUT").length,
    rateLimited: results.filter((r) => r.status === "RATE_LIMITED").length,
    error: results.filter((r) => r.status === "ERROR").length,
    notConfigured: results.filter((r) => r.status === "NOT_CONFIGURED").length,
  };

  return {
    probedAt: new Date(startedAt).toISOString(),
    elapsedMs: Math.max(0, now() - startedAt),
    timeoutMs,
    concurrency,
    readOnly: true,
    counts,
    results,
  };
}
