// Local Coding CLIs & Agent Runtimes catalog + category classifier across BYOK & non-BYOK records.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Category } from "../../../core/src/schema/record.ts";
import { getByokProvider, resolveByokProviderId } from "./byok-providers.ts";
import type { DashboardCategory, LocalCliSpec } from "./types.ts";

export const LOCAL_CLIS: readonly LocalCliSpec[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    shortLabel: "Claude Code",
    category: "cli",
    aliases: ["claude-code", "claude", "claude-cli", "claudecode"],
    logPaths: [".claude/projects", ".claude"],
    binaryNames: ["claude"],
  },
  {
    id: "codex",
    name: "OpenAI Codex CLI",
    shortLabel: "Codex CLI",
    category: "cli",
    aliases: ["codex", "codex-cli", "openai-codex"],
    logPaths: [".codex/sessions", ".codex"],
    binaryNames: ["codex"],
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    shortLabel: "Gemini CLI",
    category: "cli",
    aliases: ["gemini-cli", "geminicli"],
    logPaths: [".gemini", ".config/gemini-cli"],
    binaryNames: ["gemini"],
  },
  {
    id: "cursor",
    name: "Cursor",
    shortLabel: "Cursor",
    category: "cli",
    aliases: ["cursor", "cursor-cli", "cursor-agent"],
    logPaths: [".cursor", ".config/Cursor"],
    binaryNames: ["cursor", "cursor-agent"],
  },
  {
    id: "opencode",
    name: "OpenCode",
    shortLabel: "OpenCode",
    category: "cli",
    aliases: ["opencode", "open-code"],
    logPaths: [".local/share/opencode", ".config/opencode"],
    binaryNames: ["opencode"],
  },
  {
    id: "antigravity",
    name: "Antigravity",
    shortLabel: "Antigravity",
    category: "cli",
    aliases: ["antigravity", "antigravity-cli", "agy"],
    logPaths: [".antigravity/sessions", ".antigravity", ".config/antigravity"],
    binaryNames: ["agy", "antigravity"],
  },
  {
    id: "aider",
    name: "Aider",
    shortLabel: "Aider",
    category: "cli",
    aliases: ["aider", "aider-chat"],
    logPaths: [".aider.chat.history.md", ".aider"],
    binaryNames: ["aider"],
  },
  {
    id: "windsurf",
    name: "Windsurf",
    shortLabel: "Windsurf",
    category: "cli",
    aliases: ["windsurf", "codeium-windsurf"],
    logPaths: [".codeium/windsurf", ".config/Windsurf"],
    binaryNames: ["windsurf"],
  },
  {
    id: "cline",
    name: "Cline",
    shortLabel: "Cline",
    category: "cli",
    aliases: ["cline", "claude-dev"],
    logPaths: [".cline", ".config/Code/User/globalStorage/saoudrizwan.claude-dev"],
    binaryNames: ["cline"],
  },
  {
    id: "roo-code",
    name: "Roo Code",
    shortLabel: "Roo Code",
    category: "cli",
    aliases: ["roo-code", "roo", "roocode"],
    logPaths: [".roo-code/tasks", ".roo-code", ".config/Code/User/globalStorage/rooveterinaryinc.roo-cline"],
    binaryNames: ["roo"],
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    shortLabel: "Copilot",
    category: "cli",
    aliases: ["copilot", "github-copilot", "copilot-cli"],
    logPaths: [".config/github-copilot", ".copilot"],
    binaryNames: ["github-copilot-cli", "copilot"],
  },
  {
    id: "augment",
    name: "Augment Code",
    shortLabel: "Augment",
    category: "cli",
    aliases: ["augment", "augment-code", "auggie"],
    logPaths: [".augment/logs", ".augment"],
    binaryNames: ["auggie", "augment"],
  },
  {
    id: "openclaw",
    name: "OpenClaw",
    shortLabel: "OpenClaw",
    category: "cli",
    aliases: ["openclaw", "open-claw"],
    logPaths: [".openclaw"],
    binaryNames: ["openclaw"],
  },
] as const;

export const LOCAL_CLI_MAP: ReadonlyMap<string, LocalCliSpec> = new Map(
  LOCAL_CLIS.map((cli) => [cli.id, cli]),
);

const ALIAS_TO_CLI_ID: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const cli of LOCAL_CLIS) {
    map.set(cli.id.toLowerCase(), cli.id);
    for (const alias of cli.aliases) {
      const normalized = alias.trim().toLowerCase();
      if (normalized && !map.has(normalized)) map.set(normalized, cli.id);
    }
  }
  return map;
})();

export function resolveLocalCliId(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  return cleaned ? ALIAS_TO_CLI_ID.get(cleaned) : undefined;
}

/** Normalize any provider id to its canonical Local CLI id or BYOK provider id when known. */
export function canonicalProviderId(raw: string): string {
  const cli = resolveLocalCliId(raw);
  if (cli) return cli;
  const byok = resolveByokProviderId(raw);
  if (byok) return byok;
  return raw.trim().toLowerCase();
}

const IMPORTED_SOURCE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  viberank: "Viberank (imported)",
  "ccusage-import": "ccusage (imported)",
  tokscale: "Tokscale (imported)",
  wakatime: "WakaTime (imported)",
  codestats: "Code::Stats (imported)",
  clauderank: "ClaudeRank (imported)",
  vibecodingstats: "VibeCodingStats (imported)",
  "csv-import": "CSV Import",
  "json-import": "JSON Import",
};

export function displayProviderName(providerId: string): string {
  const imported = IMPORTED_SOURCE_DISPLAY_NAMES[providerId.trim().toLowerCase()];
  if (imported) return imported;
  const cli = LOCAL_CLI_MAP.get(providerId) ?? LOCAL_CLI_MAP.get(resolveLocalCliId(providerId) ?? "");
  if (cli) return cli.name;
  const byok = getByokProvider(providerId);
  if (byok) return byok.name;
  return providerId;
}

export function classifyDashboardCategory(providerId: string, recordCategory?: Category | string): DashboardCategory {
  if (resolveLocalCliId(providerId) || recordCategory === "coding") return "cli";
  const byok = getByokProvider(providerId);
  if (byok) return byok.category;
  if (recordCategory === "image" || recordCategory === "video" || recordCategory === "3d") return "media";
  if (recordCategory === "audio" || recordCategory === "music") return "audio";
  if (recordCategory === "llm") return "chat";
  return "utility";
}

export interface DetectedLocalCli {
  readonly id: string;
  readonly name: string;
  readonly logsPresent: boolean;
  readonly detectedLogPath?: string;
  readonly binaryPresent: boolean;
  readonly detectedBinaryPath?: string;
}

function findBinaryOnPath(binaryNames: readonly string[], pathEnv: string): string | undefined {
  const dirs = pathEnv.split(process.platform === "win32" ? ";" : ":").filter(Boolean);
  for (const name of binaryNames) {
    for (const dir of dirs) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

export function detectLocalClis(opts: {
  homeDir?: string;
  pathEnv?: string;
} = {}): DetectedLocalCli[] {
  const home = opts.homeDir ?? homedir();
  const pathEnv = opts.pathEnv ?? (process.env.PATH ?? "");
  return LOCAL_CLIS.map((cli) => {
    const matchedLog = cli.logPaths
      .map((rel) => join(home, rel))
      .find((full) => existsSync(full));
    const matchedBin = findBinaryOnPath(cli.binaryNames, pathEnv);
    return {
      id: cli.id,
      name: cli.name,
      logsPresent: Boolean(matchedLog),
      ...(matchedLog ? { detectedLogPath: matchedLog } : {}),
      binaryPresent: Boolean(matchedBin),
      ...(matchedBin ? { detectedBinaryPath: matchedBin } : {}),
    };
  });
}
