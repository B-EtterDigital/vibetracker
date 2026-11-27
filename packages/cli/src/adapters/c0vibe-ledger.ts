// C0VIBE local usage ledger & key-binding metadata reader.
// Parses real on-disk C0VIBE/C0X ledgers with zero fabricated data:
//   1. core-agent/usage/*.jsonl and usage/*.jsonl (Core Agent UsageEvent + ByoCreativeUsage records)
//   2. cost_tracker_data.json (C0DIC / transcription cost log)
//   3. c0chat-generated-images/_generated-images-index.jsonl (only rows with explicit provider)
//   4. secure-credentials.json (KEY NAMES ONLY — never reads, decrypts, logs, or returns values!)

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Category, NormalizedRecord, Unit } from "../../../core/src/schema/record.ts";
import {
  BYOK_PROVIDERS,
  canonicalProviderId,
  getByokProvider,
  resolveByokProviderId,
  resolveLocalCliId,
} from "../registry/index.ts";

export interface C0VibeLedgerSourceInfo {
  readonly path: string;
  readonly kind: "usage-jsonl" | "cost-tracker" | "generated-images" | "secure-credentials";
  readonly exists: boolean;
  readonly fileCount: number;
  readonly recordCount: number;
  readonly skippedCountOnly: number;
  readonly skippedMalformed: number;
}

export interface C0VibeLedgerSnapshot {
  readonly roots: readonly string[];
  readonly activeRoot?: string;
  readonly records: NormalizedRecord[];
  readonly sources: C0VibeLedgerSourceInfo[];
  /** Canonical BYOK provider IDs whose storage key NAME exists in C0VIBE secure-credentials.json. */
  readonly configuredByokIds: ReadonlySet<string>;
  readonly warnings: string[];
}

export interface C0VibeLedgerOptions {
  /** Override search roots (used in unit tests). */
  readonly roots?: readonly string[];
  /** Override home directory for default discovery. */
  readonly homeDir?: string;
  /** Skip reading C0VIBE ledgers entirely when false. */
  readonly enabled?: boolean;
}

export function defaultC0VibeRoots(home = homedir()): string[] {
  const candidates = [
    process.env.C0VIBE_USER_DATA,
    process.env.C0X_USER_DATA,
    join(home, ".config", "C0VIBE"),
    join(home, ".config", "c0x"),
    join(home, ".config", "c0vibe"),
    join(home, "Library", "Application Support", "C0VIBE"),
    join(home, ".local", "share", "C0VIBE"),
  ].filter((p): p is string => Boolean(p && p.trim()));
  return [...new Set(candidates)];
}

function toIsoTimestamp(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    // Handle both epoch ms and epoch seconds cleanly.
    const ms = value < 1e11 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const t = Date.parse(value);
    return Number.isNaN(t) ? undefined : new Date(t).toISOString();
  }
  return undefined;
}

function posNum(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function nonNegNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function inferRecordCategory(providerId: string, kindOrLane: string, mediaHint?: string): Category {
  if (resolveLocalCliId(providerId)) return "coding";
  const hint = `${kindOrLane} ${mediaHint ?? ""}`.toLowerCase();
  if (/\b3d\b|mesh/.test(hint)) return "3d";
  if (/video|clip|motion/.test(hint)) return "video";
  if (/music|song|track|suno|mureka|sonauto/.test(hint)) return "music";
  if (/voice|audio|tts|speech|transcrib|whisper|hear|speak/.test(hint)) return "audio";
  if (/image|photo|vector|trace|icon|picture/.test(hint)) return "image";
  const byok = getByokProvider(providerId);
  if (byok) {
    if (byok.category === "chat") return "llm";
    if (byok.category === "audio") return byok.unitKind === "tracks" ? "music" : "audio";
    if (byok.category === "media") {
      if (byok.unitKind === "meshes") return "3d";
      if (byok.unitKind === "video_sec") return "video";
      return "image";
    }
    return "other";
  }
  return "llm";
}

function mapBillingToSource(billing: unknown, isLocalProvider: boolean): NormalizedRecord["source"] {
  if (isLocalProvider || billing === "local") return "local";
  if (billing === "own-key" || billing === "byok" || billing === "hosted") return "ledger";
  if (billing === "subscription") return "log";
  return "ledger";
}

/**
 * Parse a single JSON object from C0VIBE `core-agent/usage/*.jsonl` or `usage/*.jsonl`.
 * Supports BOTH:
 *  - Core Agent `UsageEvent` (`at`, `lane`, `kind`, `provider`, `model`, `tokensIn`, `tokensOut`, `cachedTokensIn`, `costUsd`, `billing`, `durationMs`)
 *  - `ByoCreativeUsage` records (`ts`/`at`, `provider`, `model`, `operation`/`kind`, `images`/`videoSeconds`/`audioSeconds`/`characters`/`tracks`/`meshes`/`credits`, `costUsd`/`costUSD`)
 * Returns `null` for count-only zero-usage `device` UI action rows.
 */
export function parseC0VibeUsageLine(raw: unknown): NormalizedRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const rawProvider = typeof obj.provider === "string" ? obj.provider.trim() : "";
  if (!rawProvider) return null;

  const ts = toIsoTimestamp(obj.ts ?? obj.at ?? obj.timestamp ?? obj.createdAt);
  if (!ts) return null;

  const tokensIn = posNum(obj.tokensIn ?? obj.inputTokens ?? obj.promptTokens);
  const tokensOut = posNum(obj.tokensOut ?? obj.outputTokens ?? obj.completionTokens);
  const cachedTokensIn = Math.min(tokensIn, posNum(obj.cachedTokensIn ?? obj.cacheReadTokens ?? obj.cachedTokens));
  const cacheCreate = posNum(obj.cacheCreateTokens ?? obj.cacheCreationTokens);
  const totalTokens = tokensIn + tokensOut + cacheCreate;

  const images = posNum(obj.images ?? obj.imageCount);
  const videoSeconds = posNum(obj.videoSeconds ?? obj.clipSeconds);
  const audioSeconds = posNum(obj.audioSeconds);
  const durationSeconds = posNum(obj.durationSeconds)
    || videoSeconds
    || audioSeconds
    || (posNum(obj.durationMs) > 0 ? posNum(obj.durationMs) / 1000 : 0);
  const characters = posNum(obj.characters ?? obj.chars ?? obj.characterCount);
  const tracks = posNum(obj.tracks ?? obj.trackCount);
  const meshes = posNum(obj.meshes ?? obj.meshCount);
  const credits = posNum(obj.credits ?? obj.providerCredits ?? obj.creditsConsumed);
  const explicitCost = nonNegNum(obj.costUsd ?? obj.costUSD ?? obj.usd ?? obj.usdEst);

  // Skip count-only local UI app-action rows (e.g. `provider: "device"`, lane: "act", 0 tokens, $0).
  const isDeviceUiAction =
    rawProvider.toLowerCase() === "device"
    && totalTokens === 0
    && images === 0
    && videoSeconds === 0
    && characters === 0
    && tracks === 0
    && meshes === 0
    && credits === 0
    && (explicitCost === undefined || explicitCost === 0);
  if (isDeviceUiAction) return null;

  const provider = canonicalProviderId(rawProvider);
  const kind = typeof obj.kind === "string" ? obj.kind : (typeof obj.type === "string" ? obj.type : "");
  const lane = typeof obj.lane === "string" ? obj.lane : "";
  const operation = typeof obj.operation === "string" && obj.operation.trim()
    ? obj.operation.trim()
    : (kind || lane || "usage");
  const model = typeof obj.model === "string" && obj.model.trim() && obj.model !== "unknown"
    ? obj.model.trim()
    : undefined;

  const isLocal = rawProvider.toLowerCase().includes("local")
    || rawProvider.toLowerCase() === "kokoro"
    || rawProvider.toLowerCase() === "piper"
    || obj.billing === "local";
  const category = inferRecordCategory(provider, `${lane} ${kind} ${operation}`, meshes > 0 ? "3d" : tracks > 0 ? "music" : images > 0 ? "image" : videoSeconds > 0 ? "video" : undefined);

  let unit: Unit = "request";
  let rawAmount = 1;
  let rawUnit = "requests";
  let quantity = 1;
  let outputQuantity: number | undefined;
  let outputUnit: NormalizedRecord["outputUnit"];

  if (totalTokens > 0) {
    unit = "token";
    rawAmount = totalTokens;
    rawUnit = "tokens";
    quantity = 1;
  } else if (credits > 0) {
    unit = "credit";
    rawAmount = credits;
    rawUnit = "credits";
    quantity = images || tracks || meshes || 1;
    if (images > 0) { outputQuantity = images; outputUnit = "image"; }
    else if (tracks > 0) { outputQuantity = tracks; outputUnit = "track"; }
  } else if (meshes > 0) {
    unit = "request";
    rawAmount = meshes;
    rawUnit = "meshes";
    quantity = meshes;
    outputQuantity = meshes;
    outputUnit = "file";
  } else if (tracks > 0) {
    unit = "clip";
    rawAmount = tracks;
    rawUnit = "tracks";
    quantity = tracks;
    outputQuantity = tracks;
    outputUnit = "track";
  } else if (images > 0) {
    unit = "image";
    rawAmount = images;
    rawUnit = "images";
    quantity = images;
    outputQuantity = images;
    outputUnit = "image";
  } else if (characters > 0) {
    unit = "character";
    rawAmount = characters;
    rawUnit = "characters";
    quantity = characters;
  } else if (videoSeconds > 0) {
    unit = "second";
    rawAmount = videoSeconds;
    rawUnit = "seconds";
    quantity = 1;
    outputQuantity = 1;
    outputUnit = "clip";
  } else if (durationSeconds > 0 && (category === "audio" || category === "video" || category === "music")) {
    unit = "second";
    rawAmount = Number(durationSeconds.toFixed(3));
    rawUnit = "seconds";
    quantity = 1;
  }

  const id = typeof obj.id === "string" && obj.id.trim() ? `c0vibe:${obj.id.trim()}` : undefined;
  const billing = obj.billing;
  const source = mapBillingToSource(billing, isLocal);

  return {
    ts,
    provider,
    category,
    operation,
    ...(model ? { model } : {}),
    quantity,
    unit,
    rawAmount,
    rawUnit,
    ...(totalTokens > 0
      ? {
          tokenUsage: {
            input: Math.max(0, tokensIn - cachedTokensIn),
            output: tokensOut,
            cacheRead: cachedTokensIn,
            cacheCreate,
          },
        }
      : {}),
    ...(outputQuantity != null ? { outputQuantity, outputUnit } : {}),
    ...(durationSeconds > 0 ? { durationSeconds: Number(durationSeconds.toFixed(3)) } : {}),
    ...(explicitCost !== undefined && (explicitCost > 0 || isLocal) ? { usdEst: Number(explicitCost.toFixed(6)) } : {}),
    source,
    confidence: explicitCost !== undefined ? "high" : "medium",
    verified: false,
    toolId: "c0vibe",
    ...(id ? { sourceEventId: id } : {}),
  };
}

/**
 * Parse a `cost_tracker_data.json` entry (`{ timestamp, model, durationMinutes, costUSD, provider, sessionId }`).
 */
export function parseCostTrackerEntry(raw: unknown, index: number): NormalizedRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const ts = toIsoTimestamp(entry.timestamp);
  if (!ts) return null;
  const rawProvider = typeof entry.provider === "string" ? entry.provider.trim() : "";
  if (!rawProvider) return null;
  const provider = canonicalProviderId(rawProvider);
  const durationMinutes = posNum(entry.durationMinutes);
  const durationSeconds = Number((durationMinutes * 60).toFixed(3));
  const costUsd = nonNegNum(entry.costUSD ?? entry.costUsd);
  const model = typeof entry.model === "string" && entry.model.trim() ? entry.model.trim() : undefined;
  const isLocal = rawProvider.toLowerCase().includes("local")
    || rawProvider.toLowerCase().includes("offline")
    || (model?.toLowerCase().includes("faster-whisper") ?? false);

  return {
    ts,
    provider,
    category: "audio",
    operation: "transcription",
    ...(model ? { model } : {}),
    quantity: 1,
    unit: "second",
    rawAmount: durationSeconds > 0 ? durationSeconds : 1,
    rawUnit: durationSeconds > 0 ? "seconds" : "requests",
    ...(durationSeconds > 0 ? { durationSeconds } : {}),
    ...(costUsd !== undefined ? { usdEst: Number(costUsd.toFixed(6)) } : {}),
    source: isLocal ? "local" : "ledger",
    confidence: "high",
    verified: false,
    toolId: "c0vibe",
    sourceEventId: `c0vibe-cost:${entry.timestamp}:${provider}:${index}`,
    ...(typeof entry.sessionId === "string" && entry.sessionId ? { sessionId: entry.sessionId } : {}),
  };
}

/**
 * Read ONLY credential key names from C0VIBE `secure-credentials.json` — NEVER reads, logs,
 * decrypts, or returns secret values.
 */
export function readC0VibeConfiguredByokKeys(filePath: string, warnings: string[]): Set<string> {
  const configured = new Set<string>();
  if (!existsSync(filePath)) return configured;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as { credentials?: Record<string, unknown> };
    const creds = parsed?.credentials;
    if (!creds || typeof creds !== "object" || Array.isArray(creds)) return configured;
    const keySet = new Set(Object.keys(creds));
    for (const provider of BYOK_PROVIDERS) {
      if (provider.c0vibeStorageKeys.some((storageKey) => keySet.has(storageKey))) {
        configured.add(provider.id);
      }
    }
  } catch (err) {
    warnings.push(`c0vibe secure-credentials metadata unreadable at ${filePath}: ${(err as Error).message}`);
  }
  return configured;
}

function readUsageJsonlDir(
  dirPath: string,
  records: NormalizedRecord[],
  warnings: string[],
): C0VibeLedgerSourceInfo {
  if (!existsSync(dirPath)) {
    return { path: dirPath, kind: "usage-jsonl", exists: false, fileCount: 0, recordCount: 0, skippedCountOnly: 0, skippedMalformed: 0 };
  }
  let files: string[] = [];
  try {
    files = readdirSync(dirPath)
      .filter((name) => name.endsWith(".jsonl") && !name.includes(".tmp"))
      .sort();
  } catch (err) {
    warnings.push(`cannot list ${dirPath}: ${(err as Error).message}`);
    return { path: dirPath, kind: "usage-jsonl", exists: true, fileCount: 0, recordCount: 0, skippedCountOnly: 0, skippedMalformed: 0 };
  }

  let recordCount = 0;
  let skippedCountOnly = 0;
  let skippedMalformed = 0;

  for (const name of files) {
    const full = join(dirPath, name);
    try {
      const size = statSync(full).size;
      if (size === 0) continue;
      const content = readFileSync(full, "utf8");
      let pos = 0;
      while (pos < content.length) {
        const nl = content.indexOf("\n", pos);
        const end = nl === -1 ? content.length : nl;
        const line = content.slice(pos, end).trim();
        pos = end + 1;
        if (!line) continue;
        // Fast-path filter: skip zero-token, zero-cost C0VIBE UI device action pings (~400k rows/mo).
        if (
          line.includes('"provider":"device"')
          && line.includes('"tokensIn":0')
          && line.includes('"tokensOut":0')
          && line.includes('"costUsd":0')
        ) {
          skippedCountOnly++;
          continue;
        }
        try {
          const parsed = JSON.parse(line);
          const rec = parseC0VibeUsageLine(parsed);
          if (rec) {
            records.push(rec);
            recordCount++;
          } else {
            skippedCountOnly++;
          }
        } catch (parseErr) {
          skippedMalformed++;
          if (skippedMalformed <= 3) {
            warnings.push(`skipped malformed line in ${name}: ${(parseErr as Error).message}`);
          }
        }
      }
    } catch (err) {
      warnings.push(`cannot read ${full}: ${(err as Error).message}`);
    }
  }

  return {
    path: dirPath,
    kind: "usage-jsonl",
    exists: true,
    fileCount: files.length,
    recordCount,
    skippedCountOnly,
    skippedMalformed,
  };
}

function readCostTrackerFile(
  filePath: string,
  records: NormalizedRecord[],
  warnings: string[],
): C0VibeLedgerSourceInfo {
  if (!existsSync(filePath)) {
    return { path: filePath, kind: "cost-tracker", exists: false, fileCount: 0, recordCount: 0, skippedCountOnly: 0, skippedMalformed: 0 };
  }
  let recordCount = 0;
  let skippedMalformed = 0;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as { usageLog?: unknown[] };
    const log = Array.isArray(parsed?.usageLog) ? parsed.usageLog : [];
    for (let i = 0; i < log.length; i++) {
      const rec = parseCostTrackerEntry(log[i], i);
      if (rec) {
        records.push(rec);
        recordCount++;
      } else {
        skippedMalformed++;
      }
    }
  } catch (err) {
    warnings.push(`cannot parse ${filePath}: ${(err as Error).message}`);
  }
  return {
    path: filePath,
    kind: "cost-tracker",
    exists: true,
    fileCount: 1,
    recordCount,
    skippedCountOnly: 0,
    skippedMalformed,
  };
}

function readGeneratedImagesIndex(
  filePath: string,
  records: NormalizedRecord[],
  warnings: string[],
): C0VibeLedgerSourceInfo {
  if (!existsSync(filePath)) {
    return { path: filePath, kind: "generated-images", exists: false, fileCount: 0, recordCount: 0, skippedCountOnly: 0, skippedMalformed: 0 };
  }
  let recordCount = 0;
  let skippedCountOnly = 0;
  let skippedMalformed = 0;
  try {
    const lines = readFileSync(filePath, "utf8").split("\n");
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        if (obj.deletedAt) { skippedCountOnly++; continue; }
        const rawProvider = typeof obj.provider === "string" ? obj.provider.trim() : "";
        // Never invent provider attribution when provider is null/absent.
        if (!rawProvider) { skippedCountOnly++; continue; }
        const ts = toIsoTimestamp(obj.createdAt ?? obj.ts);
        if (!ts) { skippedMalformed++; continue; }
        const provider = resolveByokProviderId(rawProvider) ?? canonicalProviderId(rawProvider);
        const model = typeof obj.model === "string" && obj.model.trim() ? obj.model.trim() : undefined;
        records.push({
          ts,
          provider,
          category: "image",
          operation: "generate_image",
          ...(model ? { model } : {}),
          quantity: 1,
          unit: "image",
          rawAmount: 1,
          rawUnit: "images",
          outputQuantity: 1,
          outputUnit: "image",
          source: "log",
          confidence: "medium",
          verified: false,
          toolId: "c0vibe",
          ...(typeof obj.id === "string" && obj.id ? { sourceEventId: `c0vibe-img:${obj.id}` } : {}),
        });
        recordCount++;
      } catch (err) {
        skippedMalformed++;
        if (skippedMalformed <= 3) {
          warnings.push(`skipped malformed generated-images row: ${(err as Error).message}`);
        }
      }
    }
  } catch (err) {
    warnings.push(`cannot read ${filePath}: ${(err as Error).message}`);
  }
  return {
    path: filePath,
    kind: "generated-images",
    exists: true,
    fileCount: 1,
    recordCount,
    skippedCountOnly,
    skippedMalformed,
  };
}

export function loadC0VibeLedger(opts: C0VibeLedgerOptions = {}): C0VibeLedgerSnapshot {
  if (opts.enabled === false) {
    return { roots: [], records: [], sources: [], configuredByokIds: new Set(), warnings: [] };
  }
  const roots = opts.roots ? [...opts.roots] : defaultC0VibeRoots(opts.homeDir);
  const records: NormalizedRecord[] = [];
  const sources: C0VibeLedgerSourceInfo[] = [];
  const configuredByokIds = new Set<string>();
  const warnings: string[] = [];
  let activeRoot: string | undefined;

  for (const root of roots) {
    if (!existsSync(root)) continue;
    if (!activeRoot) activeRoot = root;

    const coreUsageDir = join(root, "core-agent", "usage");
    const directUsageDir = join(root, "usage");
    const costTrackerPath = join(root, "cost_tracker_data.json");
    const imagesIndexPath = join(root, "c0chat-generated-images", "_generated-images-index.jsonl");
    const secureCredsPath = join(root, "secure-credentials.json");

    if (existsSync(coreUsageDir)) {
      sources.push(readUsageJsonlDir(coreUsageDir, records, warnings));
    }
    if (existsSync(directUsageDir)) {
      sources.push(readUsageJsonlDir(directUsageDir, records, warnings));
    }
    if (existsSync(costTrackerPath)) {
      sources.push(readCostTrackerFile(costTrackerPath, records, warnings));
    }
    if (existsSync(imagesIndexPath)) {
      sources.push(readGeneratedImagesIndex(imagesIndexPath, records, warnings));
    }
    if (existsSync(secureCredsPath)) {
      const found = readC0VibeConfiguredByokKeys(secureCredsPath, warnings);
      for (const id of found) configuredByokIds.add(id);
      sources.push({
        path: secureCredsPath,
        kind: "secure-credentials",
        exists: true,
        fileCount: 1,
        recordCount: found.size,
        skippedCountOnly: 0,
        skippedMalformed: 0,
      });
    }
  }

  return {
    roots,
    ...(activeRoot ? { activeRoot } : {}),
    records,
    sources,
    configuredByokIds,
    warnings,
  };
}
