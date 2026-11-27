// Shared type contracts for the Universal 37-Provider BYOK Registry & Local CLI catalog.

export type ByokCategory = "chat" | "media" | "audio" | "utility";
export type DashboardCategory = ByokCategory | "cli";

export type UnitKind =
  | "tokens"
  | "images"
  | "video_sec"
  | "audio_chars"
  | "tracks"
  | "meshes"
  | "requests"
  | "credits";

export type PricingBasis = "ledger-exact" | "est" | "unpriced";

export type AuthScheme =
  | "bearer"
  | "x-api-key"
  | "key-header"
  | "x-key"
  | "xi-api-key"
  | "basic-pair"
  | "none";

export type LiveProbeMode = "balance" | "quota" | "costs" | "account" | "none";

export type LiveProbeResponseKind =
  | "openrouter-credits"
  | "deepseek-balance"
  | "elevenlabs-subscription"
  | "openai-costs"
  | "anthropic-costs"
  | "fal-billing"
  | "recraft-me"
  | "kie-credit"
  | "runway-org"
  | "luma-credits"
  | "replicate-account"
  | "meshy-balance"
  | "tripo-balance"
  | "fish-credit"
  | "sunoapi-credit"
  | "mureka-billing"
  | "vectorizer-account"
  | "bfl-credits"
  | "wavespeed-balance"
  | "huggingface-whoami";

export interface LiveProbeSpec {
  readonly supported: boolean;
  readonly mode: LiveProbeMode;
  readonly endpoint?: string;
  readonly method?: "GET";
  readonly authScheme: AuthScheme;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly requiresAdminKey?: boolean;
  readonly adminEnvVars?: readonly string[];
  readonly responseKind?: LiveProbeResponseKind;
  readonly note: string;
}

export interface PricingReference {
  readonly unitKind: UnitKind;
  /** Published reference USD per `unitScale` units; omitted when pricing varies too widely to guess. */
  readonly usdPerScale?: number;
  readonly unitScale?: number;
  readonly note: string;
}

export interface ByokProviderSpec {
  readonly id: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly category: ByokCategory;
  readonly unitKind: UnitKind;
  /** Primary env var first, followed by common aliases and VT_* overrides. */
  readonly envVars: readonly string[];
  /** Secondary env vars for pair credentials (e.g. Vectorizer API Secret, Kling Secret Key). */
  readonly secondaryEnvVars?: readonly string[];
  /** C0VIBE secure-credentials.json storage key names (metadata presence check only). */
  readonly c0vibeStorageKeys: readonly string[];
  readonly keySwitchGroup: "chat" | "images" | "voice" | "vectors" | "shop";
  /** Lowercase aliases normalized from C0VIBE ledgers and VibeTRACKER records. */
  readonly aliases: readonly string[];
  readonly keyPrefix?: string;
  readonly docsUrl: string;
  readonly pricing: PricingReference;
  readonly liveProbe: LiveProbeSpec;
}

export interface LocalCliSpec {
  readonly id: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly category: "cli";
  readonly aliases: readonly string[];
  /** Paths relative to user home directory that indicate local CLI logs/config. */
  readonly logPaths: readonly string[];
  readonly binaryNames: readonly string[];
}

export interface CategoryMeta {
  readonly id: DashboardCategory;
  readonly label: string;
  readonly shortLabel: string;
  readonly glyph: string;
  readonly fillChar: string;
}
