// Unified local ledger loader: merges VibeTRACKER's records.jsonl with C0VIBE local usage ledgers,
// deduplicating cleanly and canonicalizing provider IDs across all 37 BYOK providers + local CLIs.

import type { NormalizedRecord } from "../../../core/src/schema/record.ts";
import { canonicalProviderId } from "../registry/index.ts";
import { loadC0VibeLedger, type C0VibeLedgerOptions, type C0VibeLedgerSnapshot } from "./c0vibe-ledger.ts";

export interface UnifiedLedgerResult {
  readonly records: NormalizedRecord[];
  readonly vtRecordCount: number;
  readonly c0vibeRecordCount: number;
  readonly dedupedCount: number;
  readonly c0vibe: C0VibeLedgerSnapshot;
  readonly c0vibeLedgerProviderIds: ReadonlySet<string>;
}

function dedupeKey(record: NormalizedRecord): string {
  if (record.sourceEventId) return `eid:${record.sourceEventId}`;
  return [
    record.ts,
    record.provider,
    record.operation,
    record.model ?? "",
    record.rawAmount,
    record.rawUnit,
    record.usdEst ?? "",
  ].join("|");
}

export function normalizeProviderRecord(record: NormalizedRecord): NormalizedRecord {
  const canonical = canonicalProviderId(record.provider);
  return canonical === record.provider ? record : { ...record, provider: canonical };
}

export function mergeUnifiedLedger(
  vtRecords: readonly NormalizedRecord[],
  c0vibeOpts: C0VibeLedgerOptions = {},
): UnifiedLedgerResult {
  const c0vibe = loadC0VibeLedger(c0vibeOpts);
  const seen = new Set<string>();
  const merged: NormalizedRecord[] = [];
  let dedupedCount = 0;

  for (const raw of vtRecords) {
    const rec = normalizeProviderRecord(raw);
    const key = dedupeKey(rec);
    if (seen.has(key)) {
      dedupedCount++;
      continue;
    }
    seen.add(key);
    merged.push(rec);
  }

  const c0vibeLedgerProviderIds = new Set<string>();
  for (const raw of c0vibe.records) {
    const rec = normalizeProviderRecord(raw);
    c0vibeLedgerProviderIds.add(rec.provider);
    const key = dedupeKey(rec);
    if (seen.has(key)) {
      dedupedCount++;
      continue;
    }
    seen.add(key);
    merged.push(rec);
  }

  return {
    records: merged,
    vtRecordCount: vtRecords.length,
    c0vibeRecordCount: c0vibe.records.length,
    dedupedCount,
    c0vibe,
    c0vibeLedgerProviderIds,
  };
}
