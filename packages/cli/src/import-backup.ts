// Safe pre-mutation backup for the local JSONL store before any import rewrites it.

import { chmodSync, copyFileSync, existsSync, statSync } from "node:fs";

export interface StoreBackupResult {
  readonly existed: boolean;
  readonly backupPath: string | null;
  readonly bytes: number;
  readonly warning?: string;
}

function formatBackupStamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
    "-",
    pad(now.getUTCHours()),
    pad(now.getUTCMinutes()),
    pad(now.getUTCSeconds()),
  ].join("");
}

/**
 * Copy `storePath` to `<storePath>.bak-import-<YYYYMMDD-HHMMSS>` (mode 0600) before an import
 * mutates the ledger. Returns `{ existed: false, backupPath: null, bytes: 0 }` when the store
 * does not exist yet.
 */
export function backupStoreBeforeImport(storePath: string, now = new Date()): StoreBackupResult {
  if (!existsSync(storePath)) {
    return { existed: false, backupPath: null, bytes: 0 };
  }
  const stamp = formatBackupStamp(now);
  let backupPath = `${storePath}.bak-import-${stamp}`;
  let suffix = 1;
  while (existsSync(backupPath)) {
    backupPath = `${storePath}.bak-import-${stamp}-${suffix}`;
    suffix += 1;
  }
  copyFileSync(storePath, backupPath);
  let warning: string | undefined;
  try {
    chmodSync(backupPath, 0o600);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    warning = `backup written to ${backupPath} but chmod 0600 failed: ${msg}`;
  }
  const bytes = statSync(backupPath).size;
  return { existed: true, backupPath, bytes, ...(warning ? { warning } : {}) };
}
