// Universal 37-Provider BYOK Registry covering all 4 C0X categories:
//   1. Chat / Reasoning LLMs (11)
//   2. Image / Video / 3D Creative Media (16)
//   3. Voice / Audio / Music / Transcription (8)
//   4. Vectors & Commerce/Shop (2)
//
// Strictly read-only GET probe descriptors where providers expose public balance/quota/account APIs;
// honest "no public balance API — tracked via local ledger" descriptors everywhere else.

import type { ByokCategory, ByokProviderSpec, CategoryMeta, DashboardCategory, PricingBasis } from "./types.ts";

export const CATEGORY_META: Readonly<Record<DashboardCategory, CategoryMeta>> = {
  chat:    { id: "chat",    label: "Chat / Reasoning LLMs",         shortLabel: "Chat LLMs",      glyph: "◈", fillChar: "█" },
  media:   { id: "media",   label: "Image / Video / 3D Media",      shortLabel: "Image/Video/3D", glyph: "❖", fillChar: "▓" },
  audio:   { id: "audio",   label: "Voice / Audio / Music",         shortLabel: "Voice/Audio",    glyph: "♪", fillChar: "▒" },
  utility: { id: "utility", label: "Vectors & Commerce/Shop",       shortLabel: "Vectors/Shop",   glyph: "⬡", fillChar: "░" },
  cli:     { id: "cli",     label: "Local Coding CLIs",             shortLabel: "Coding CLIs",    glyph: "⌘", fillChar: "█" },
};

export const BYOK_CATEGORIES: readonly ByokCategory[] = ["chat", "media", "audio", "utility"];
export const DASHBOARD_CATEGORIES: readonly DashboardCategory[] = ["cli", "chat", "media", "audio", "utility"];

export const BYOK_PROVIDERS: readonly ByokProviderSpec[] = [
  // =========================================================================
  // 1. CHAT / REASONING LLMs (11)
  // =========================================================================
  {
    id: "openai",
    name: "OpenAI",
    shortLabel: "OpenAI",
    category: "chat",
    unitKind: "tokens",
    envVars: ["OPENAI_API_KEY", "OPENAI_ADMIN_KEY", "VT_OPENAI_ADMIN_KEY"],
    c0vibeStorageKeys: ["byok.openaiApiKey", "admin.byok.openaiApiKey", "openaiApiKey"],
    keySwitchGroup: "chat",
    aliases: ["openai", "openai-api", "realtime-openai", "openai-realtime", "gpt", "whisper", "openai-compatible"],
    keyPrefix: "sk-",
    docsUrl: "https://platform.openai.com/api-keys",
    pricing: { unitKind: "tokens", note: "Model-specific token rates or exact ledger cost" },
    liveProbe: {
      supported: true,
      mode: "costs",
      endpoint: "https://api.openai.com/v1/organization/costs",
      method: "GET",
      authScheme: "bearer",
      requiresAdminKey: true,
      adminEnvVars: ["OPENAI_ADMIN_KEY", "VT_OPENAI_ADMIN_KEY"],
      responseKind: "openai-costs",
      note: "Org Costs API (requires sk-admin-* key; standard keys tracked via local ledger)",
    },
  },
  {
    id: "anthropic",
    name: "Anthropic",
    shortLabel: "Anthropic",
    category: "chat",
    unitKind: "tokens",
    envVars: ["ANTHROPIC_API_KEY", "ANTHROPIC_ADMIN_KEY", "VT_ANTHROPIC_ADMIN_KEY"],
    c0vibeStorageKeys: ["byok.anthropicApiKey", "admin.byok.anthropicApiKey", "anthropicApiKey"],
    keySwitchGroup: "chat",
    aliases: ["anthropic", "anthropic-api", "claude-api"],
    keyPrefix: "sk-ant-",
    docsUrl: "https://console.anthropic.com/settings/keys",
    pricing: { unitKind: "tokens", note: "Model-specific token rates or exact ledger cost" },
    liveProbe: {
      supported: true,
      mode: "costs",
      endpoint: "https://api.anthropic.com/v1/organizations/cost_report",
      method: "GET",
      authScheme: "x-api-key",
      extraHeaders: { "anthropic-version": "2023-06-01" },
      requiresAdminKey: true,
      adminEnvVars: ["ANTHROPIC_ADMIN_KEY", "VT_ANTHROPIC_ADMIN_KEY"],
      responseKind: "anthropic-costs",
      note: "Org Cost Report API (requires sk-ant-admin* key; standard keys tracked via local ledger)",
    },
  },
  {
    id: "gemini",
    name: "Google Gemini",
    shortLabel: "Gemini",
    category: "chat",
    unitKind: "tokens",
    envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "VT_GEMINI_API_KEY"],
    c0vibeStorageKeys: ["byok.geminiApiKey", "byok.googleApiKey", "admin.byok.geminiApiKey", "admin.byok.googleApiKey", "geminiApiKey", "googleApiKey"],
    keySwitchGroup: "chat",
    aliases: ["gemini", "google-gemini", "google-ai", "google", "vertex", "vertexai"],
    keyPrefix: "AIza",
    docsUrl: "https://aistudio.google.com/app/apikey",
    pricing: { unitKind: "tokens", note: "Model-specific token rates or exact ledger cost" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    shortLabel: "OpenRouter",
    category: "chat",
    unitKind: "tokens",
    envVars: ["OPENROUTER_API_KEY", "VT_OPENROUTER_API_KEY"],
    c0vibeStorageKeys: ["byok.openrouterApiKey", "admin.byok.openrouterApiKey", "openrouterApiKey"],
    keySwitchGroup: "chat",
    aliases: ["openrouter", "openrouter.ai", "open-router"],
    keyPrefix: "sk-or-",
    docsUrl: "https://openrouter.ai/settings/keys",
    pricing: { unitKind: "tokens", note: "Exact USD via OpenRouter credits API / ledger" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://openrouter.ai/api/v1/credits",
      method: "GET",
      authScheme: "bearer",
      responseKind: "openrouter-credits",
      note: "GET /api/v1/credits (total credits & cumulative USD usage)",
    },
  },
  {
    id: "xai",
    name: "xAI (Grok)",
    shortLabel: "xAI",
    category: "chat",
    unitKind: "tokens",
    envVars: ["XAI_API_KEY", "GROK_API_KEY", "VT_XAI_API_KEY"],
    c0vibeStorageKeys: ["byok.xaiApiKey", "admin.byok.xaiApiKey", "xaiApiKey"],
    keySwitchGroup: "chat",
    aliases: ["xai", "x.ai", "grok"],
    keyPrefix: "xai-",
    docsUrl: "https://console.x.ai/",
    pricing: { unitKind: "tokens", note: "Exact ledger cost or model token table" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    shortLabel: "DeepSeek",
    category: "chat",
    unitKind: "tokens",
    envVars: ["DEEPSEEK_API_KEY", "VT_DEEPSEEK_API_KEY"],
    c0vibeStorageKeys: ["byok.deepseekApiKey", "admin.byok.deepseekApiKey", "deepseekApiKey"],
    keySwitchGroup: "chat",
    aliases: ["deepseek", "deepseek-ai", "deepseek-chat"],
    keyPrefix: "sk-",
    docsUrl: "https://platform.deepseek.com/api_keys",
    pricing: { unitKind: "tokens", note: "Exact balance API / ledger cost" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.deepseek.com/user/balance",
      method: "GET",
      authScheme: "bearer",
      responseKind: "deepseek-balance",
      note: "GET /user/balance (available balance in USD/CNY)",
    },
  },
  {
    id: "together",
    name: "Together AI",
    shortLabel: "Together",
    category: "chat",
    unitKind: "tokens",
    envVars: ["TOGETHER_API_KEY", "TOGETHERAI_API_KEY", "VT_TOGETHER_API_KEY"],
    c0vibeStorageKeys: ["byok.togetherApiKey", "admin.byok.togetherApiKey", "togetherApiKey"],
    keySwitchGroup: "chat",
    aliases: ["together", "together.ai", "together-ai", "togetherai"],
    docsUrl: "https://api.together.xyz/settings/api-keys",
    pricing: { unitKind: "tokens", note: "Model-specific token rates or exact ledger cost" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "fireworks",
    name: "Fireworks AI",
    shortLabel: "Fireworks",
    category: "chat",
    unitKind: "tokens",
    envVars: ["FIREWORKS_API_KEY", "VT_FIREWORKS_API_KEY"],
    c0vibeStorageKeys: ["byok.fireworksApiKey", "admin.byok.fireworksApiKey", "fireworksApiKey"],
    keySwitchGroup: "chat",
    aliases: ["fireworks", "fireworks-ai", "fireworks.ai"],
    keyPrefix: "fw_",
    docsUrl: "https://fireworks.ai/account/api-keys",
    pricing: { unitKind: "tokens", note: "Model-specific token rates or exact ledger cost" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "mistral",
    name: "Mistral AI",
    shortLabel: "Mistral",
    category: "chat",
    unitKind: "tokens",
    envVars: ["MISTRAL_API_KEY", "VT_MISTRAL_API_KEY"],
    c0vibeStorageKeys: ["byok.mistralApiKey", "admin.byok.mistralApiKey", "mistralApiKey"],
    keySwitchGroup: "chat",
    aliases: ["mistral", "mistral-ai", "mistral.ai"],
    docsUrl: "https://console.mistral.ai/api-keys",
    pricing: { unitKind: "tokens", note: "Model-specific token rates or exact ledger cost" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "perplexity",
    name: "Perplexity",
    shortLabel: "Perplexity",
    category: "chat",
    unitKind: "tokens",
    envVars: ["PERPLEXITY_API_KEY", "PPLX_API_KEY", "VT_PERPLEXITY_API_KEY"],
    c0vibeStorageKeys: ["byok.perplexityApiKey", "admin.byok.perplexityApiKey", "perplexityApiKey"],
    keySwitchGroup: "chat",
    aliases: ["perplexity", "pplx", "perplexity-ai"],
    keyPrefix: "pplx-",
    docsUrl: "https://www.perplexity.ai/settings/api",
    pricing: { unitKind: "tokens", note: "Request + token rates or exact ledger cost" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "cerebras",
    name: "Cerebras",
    shortLabel: "Cerebras",
    category: "chat",
    unitKind: "tokens",
    envVars: ["CEREBRAS_API_KEY", "VT_CEREBRAS_API_KEY"],
    c0vibeStorageKeys: ["byok.cerebrasApiKey", "admin.byok.cerebrasApiKey", "cerebrasApiKey"],
    keySwitchGroup: "chat",
    aliases: ["cerebras", "cerebras-cloud"],
    keyPrefix: "csk-",
    docsUrl: "https://cloud.cerebras.ai/",
    pricing: { unitKind: "tokens", note: "Model-specific token rates or exact ledger cost" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },

  // =========================================================================
  // 2. IMAGE / VIDEO / 3D CREATIVE MEDIA (16)
  // =========================================================================
  {
    id: "fal",
    name: "fal.ai",
    shortLabel: "fal.ai",
    category: "media",
    unitKind: "images",
    envVars: ["FAL_KEY", "FAL_API_KEY", "VT_FAL_KEY"],
    c0vibeStorageKeys: ["byok.falApiKey", "byok.falAiApiKey", "admin.byok.falApiKey", "falApiKey", "falAiApiKey", "falKey"],
    keySwitchGroup: "images",
    aliases: ["fal", "falai", "fal-ai", "fal.ai"],
    docsUrl: "https://fal.ai/dashboard/keys",
    pricing: { unitKind: "images", note: "Exact USD from fal usage ledger (per-MP / per-sec / per-image)" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.fal.ai/v1/account/billing?expand=credits",
      method: "GET",
      authScheme: "key-header",
      requiresAdminKey: true,
      responseKind: "fal-billing",
      note: "GET /v1/account/billing?expand=credits (ADMIN-scoped key)",
    },
  },
  {
    id: "recraft",
    name: "Recraft",
    shortLabel: "Recraft",
    category: "media",
    unitKind: "images",
    envVars: ["RECRAFT_API_KEY", "RECRAFT_API_TOKEN", "VT_RECRAFT_API_KEY"],
    c0vibeStorageKeys: ["byok.recraftApiKey", "admin.byok.recraftApiKey", "recraftApiKey"],
    keySwitchGroup: "images",
    aliases: ["recraft", "recraft.ai", "recraft-ai"],
    keyPrefix: "rck_",
    docsUrl: "https://www.recraft.ai/profile/api",
    pricing: { unitKind: "images", usdPerScale: 0.04, unitScale: 1, note: "Ref ~$0.04/image (or exact ledger USD)" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://external.api.recraft.ai/v1/users/me",
      method: "GET",
      authScheme: "bearer",
      responseKind: "recraft-me",
      note: "GET /v1/users/me (remaining Recraft API credits)",
    },
  },
  {
    id: "kie",
    name: "kie.ai",
    shortLabel: "kie.ai",
    category: "media",
    unitKind: "credits",
    envVars: ["KIE_API_KEY", "VT_KIE_API_KEY"],
    c0vibeStorageKeys: ["byok.kieApiKey", "admin.byok.kieApiKey", "kieApiKey"],
    keySwitchGroup: "images",
    aliases: ["kie", "kie.ai", "kie-ai"],
    docsUrl: "https://kie.ai/api-key",
    pricing: { unitKind: "credits", usdPerScale: 0.005, unitScale: 1, note: "Ref $0.005/credit (or exact ledger USD)" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.kie.ai/api/v1/chat/credit",
      method: "GET",
      authScheme: "bearer",
      responseKind: "kie-credit",
      note: "GET /api/v1/chat/credit (remaining kie.ai credits)",
    },
  },
  {
    id: "byteplus",
    name: "BytePlus (ModelArk)",
    shortLabel: "BytePlus",
    category: "media",
    unitKind: "video_sec",
    envVars: ["BYTEPLUS_API_KEY", "ARK_API_KEY", "VOLCENGINE_API_KEY", "VT_DOUBAO_API_KEY"],
    c0vibeStorageKeys: ["byok.byteplusApiKey", "admin.byok.byteplusApiKey", "byteplusApiKey"],
    keySwitchGroup: "images",
    aliases: ["byteplus", "bytedance", "modelark", "doubao", "volcengine", "seedance", "seedream"],
    docsUrl: "https://ai.byteplus.com/ark/region:ap-southeast-1/apikey",
    pricing: { unitKind: "video_sec", note: "Seedance video & Seedream image rates via local ledger" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "higgsfield",
    name: "Higgsfield",
    shortLabel: "Higgsfield",
    category: "media",
    unitKind: "credits",
    envVars: ["HIGGSFIELD_API_KEY", "HF_API_KEY", "VT_HIGGSFIELD_API_KEY"],
    c0vibeStorageKeys: ["byok.higgsfieldApiKey", "admin.byok.higgsfieldApiKey", "higgsfieldApiKey"],
    keySwitchGroup: "images",
    aliases: ["higgsfield", "higgsfield-mcp", "higgsfield.ai"],
    docsUrl: "https://higgsfield.ai/account",
    pricing: { unitKind: "credits", usdPerScale: 0.05, unitScale: 1, note: "Ref ~$0.05/credit top-up (or MCP ledger USD)" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public REST balance API — tracked via Higgsfield MCP & local ledger",
    },
  },
  {
    id: "sand-ai",
    name: "Sand.ai (MAGI-2)",
    shortLabel: "Sand.ai",
    category: "media",
    unitKind: "video_sec",
    envVars: ["SAND_AI_API_KEY", "SANDAI_API_KEY", "MAGI_API_KEY", "VT_SAND_AI_API_KEY"],
    c0vibeStorageKeys: ["byok.sandAiApiKey", "admin.byok.sandAiApiKey", "sandAiApiKey"],
    keySwitchGroup: "images",
    aliases: ["sand-ai", "sandai", "sand.ai", "magi", "magi-2", "magi2"],
    docsUrl: "https://sand.ai/",
    pricing: { unitKind: "video_sec", note: "MAGI-2 video generation tracked via local ledger" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "runway",
    name: "Runway",
    shortLabel: "Runway",
    category: "media",
    unitKind: "credits",
    envVars: ["RUNWAYML_API_SECRET", "RUNWAY_API_KEY", "VT_RUNWAY_API_KEY"],
    c0vibeStorageKeys: ["byok.runwayApiKey", "admin.byok.runwayApiKey", "runwayApiKey"],
    keySwitchGroup: "images",
    aliases: ["runway", "runwayml", "runway-ml"],
    keyPrefix: "key_",
    docsUrl: "https://dev.runwayml.com/",
    pricing: { unitKind: "credits", usdPerScale: 0.01, unitScale: 1, note: "Ref $0.01/credit (Runway API)" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.dev.runwayml.com/v1/organization",
      method: "GET",
      authScheme: "bearer",
      extraHeaders: { "X-Runway-Version": "2024-11-06" },
      responseKind: "runway-org",
      note: "GET /v1/organization (API creditBalance & tier limits)",
    },
  },
  {
    id: "luma",
    name: "Luma Dream Machine",
    shortLabel: "Luma",
    category: "media",
    unitKind: "video_sec",
    envVars: ["LUMAAI_API_KEY", "LUMA_API_KEY", "VT_LUMA_API_KEY"],
    c0vibeStorageKeys: ["byok.lumaApiKey", "admin.byok.lumaApiKey", "lumaApiKey"],
    keySwitchGroup: "images",
    aliases: ["luma", "lumalabs", "luma-ai", "dream-machine"],
    docsUrl: "https://lumalabs.ai/dream-machine/api/keys",
    pricing: { unitKind: "credits", usdPerScale: 0.01, unitScale: 1, note: "Dream Machine credits / ledger USD" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.lumalabs.ai/dream-machine/v1/credits",
      method: "GET",
      authScheme: "bearer",
      responseKind: "luma-credits",
      note: "GET /dream-machine/v1/credits (available credit balance)",
    },
  },
  {
    id: "kling",
    name: "Kling AI",
    shortLabel: "Kling",
    category: "media",
    unitKind: "video_sec",
    envVars: ["KLING_API_KEY", "KLING_ACCESS_KEY", "VT_KLING_ACCESS_KEY"],
    secondaryEnvVars: ["KLING_SECRET_KEY", "VT_KLING_SECRET_KEY"],
    c0vibeStorageKeys: ["byok.klingApiKey", "admin.byok.klingApiKey", "klingApiKey"],
    keySwitchGroup: "images",
    aliases: ["kling", "klingai", "kling-ai", "kuaishou-kling"],
    docsUrl: "https://klingai.com/global/dev",
    pricing: { unitKind: "video_sec", note: "Kling resource packs & per-task credits via local ledger" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via task feed & local ledger",
    },
  },
  {
    id: "wavespeed",
    name: "WaveSpeedAI",
    shortLabel: "WaveSpeed",
    category: "media",
    unitKind: "video_sec",
    envVars: ["WAVESPEED_API_KEY", "VT_WAVESPEED_API_KEY"],
    c0vibeStorageKeys: ["byok.wavespeedApiKey", "admin.byok.wavespeedApiKey", "wavespeedApiKey"],
    keySwitchGroup: "images",
    aliases: ["wavespeed", "wavespeedai", "wavespeed-ai", "wavespeed.ai"],
    docsUrl: "https://wavespeed.ai/accesskey",
    pricing: { unitKind: "video_sec", note: "Pay-per-run USD via WaveSpeed balance & local ledger" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.wavespeed.ai/api/v3/balance",
      method: "GET",
      authScheme: "bearer",
      responseKind: "wavespeed-balance",
      note: "GET /api/v3/balance (USD account balance)",
    },
  },
  {
    id: "bfl",
    name: "Black Forest Labs (FLUX)",
    shortLabel: "BFL / FLUX",
    category: "media",
    unitKind: "images",
    envVars: ["BFL_API_KEY", "BLACK_FOREST_LABS_API_KEY", "VT_BFL_API_KEY"],
    c0vibeStorageKeys: ["byok.bflApiKey", "admin.byok.bflApiKey", "bflApiKey"],
    keySwitchGroup: "images",
    aliases: ["bfl", "black-forest-labs", "blackforestlabs", "flux", "bfl.ai"],
    docsUrl: "https://api.bfl.ml/",
    pricing: { unitKind: "images", usdPerScale: 0.055, unitScale: 1, note: "Ref ~$0.04-$0.06/image (FLUX Pro)" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.bfl.ai/v1/credits",
      method: "GET",
      authScheme: "x-key",
      responseKind: "bfl-credits",
      note: "GET /v1/credits (x-key auth; remaining BFL credits)",
    },
  },
  {
    id: "runware",
    name: "Runware",
    shortLabel: "Runware",
    category: "media",
    unitKind: "images",
    envVars: ["RUNWARE_API_KEY", "VT_RUNWARE_API_KEY"],
    c0vibeStorageKeys: ["byok.runwareApiKey", "admin.byok.runwareApiKey", "runwareApiKey"],
    keySwitchGroup: "images",
    aliases: ["runware", "runware.ai", "runware-ai"],
    docsUrl: "https://my.runware.ai/keys",
    pricing: { unitKind: "images", note: "Exact per-inference USD returned on API responses / local ledger" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "replicate",
    name: "Replicate",
    shortLabel: "Replicate",
    category: "media",
    unitKind: "requests",
    envVars: ["REPLICATE_API_TOKEN", "REPLICATE_API_KEY", "VT_REPLICATE_TOKEN"],
    c0vibeStorageKeys: ["byok.replicateApiKey", "admin.byok.replicateApiKey", "replicateApiKey"],
    keySwitchGroup: "images",
    aliases: ["replicate", "replicate.com"],
    keyPrefix: "r8_",
    docsUrl: "https://replicate.com/account/api-tokens",
    pricing: { unitKind: "requests", note: "Per-GPU-sec billing via /v1/predictions & local ledger" },
    liveProbe: {
      supported: true,
      mode: "account",
      endpoint: "https://api.replicate.com/v1/account",
      method: "GET",
      authScheme: "bearer",
      responseKind: "replicate-account",
      note: "GET /v1/account (key validity & account identity; spend via predictions ledger)",
    },
  },
  {
    id: "ideogram",
    name: "Ideogram",
    shortLabel: "Ideogram",
    category: "media",
    unitKind: "images",
    envVars: ["IDEOGRAM_API_KEY", "VT_IDEOGRAM_API_KEY"],
    c0vibeStorageKeys: ["byok.ideogramApiKey", "admin.byok.ideogramApiKey", "ideogramApiKey"],
    keySwitchGroup: "images",
    aliases: ["ideogram", "ideogram.ai", "ideogram-ai"],
    docsUrl: "https://ideogram.ai/manage-api",
    pricing: { unitKind: "images", usdPerScale: 0.06, unitScale: 1, note: "Ref ~$0.03-$0.09/image (or exact ledger USD)" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "meshy",
    name: "Meshy (3D)",
    shortLabel: "Meshy",
    category: "media",
    unitKind: "meshes",
    envVars: ["MESHY_API_KEY", "VT_MESHY_API_KEY"],
    c0vibeStorageKeys: ["byok.meshyApiKey", "admin.byok.meshyApiKey", "meshyApiKey"],
    keySwitchGroup: "images",
    aliases: ["meshy", "meshy.ai", "meshy-3d"],
    keyPrefix: "msy_",
    docsUrl: "https://www.meshy.ai/settings/api",
    pricing: { unitKind: "meshes", note: "Credit-billed 3D mesh generations via balance API & local ledger" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.meshy.ai/openapi/v1/balance",
      method: "GET",
      authScheme: "bearer",
      responseKind: "meshy-balance",
      note: "GET /openapi/v1/balance (remaining Meshy credits)",
    },
  },
  {
    id: "tripo",
    name: "Tripo AI (3D)",
    shortLabel: "Tripo",
    category: "media",
    unitKind: "meshes",
    envVars: ["TRIPO_API_KEY", "TRIPO3D_API_KEY", "VT_TRIPO_API_KEY"],
    c0vibeStorageKeys: ["byok.tripoApiKey", "admin.byok.tripoApiKey", "tripoApiKey"],
    keySwitchGroup: "images",
    aliases: ["tripo", "tripo3d", "tripo-ai", "tripo3d.ai"],
    keyPrefix: "tsk_",
    docsUrl: "https://platform.tripo3d.ai/api-keys",
    pricing: { unitKind: "meshes", note: "Credit-billed 3D mesh generations via balance API & local ledger" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.tripo3d.ai/v2/openapi/user/balance",
      method: "GET",
      authScheme: "bearer",
      responseKind: "tripo-balance",
      note: "GET /v2/openapi/user/balance (available & frozen credits)",
    },
  },

  // =========================================================================
  // 3. VOICE / AUDIO / MUSIC / TRANSCRIPTION (8)
  // =========================================================================
  {
    id: "groq",
    name: "Groq (Whisper / LLM)",
    shortLabel: "Groq",
    category: "audio",
    unitKind: "requests",
    envVars: ["GROQ_API_KEY", "VT_GROQ_API_KEY"],
    c0vibeStorageKeys: ["byok.groqApiKey", "admin.byok.groqApiKey", "groqApiKey"],
    keySwitchGroup: "voice",
    aliases: ["groq", "groq-whisper", "groq-cloud", "groq.com"],
    keyPrefix: "gsk_",
    docsUrl: "https://console.groq.com/keys",
    pricing: { unitKind: "requests", note: "Exact USD from C0VIBE cost_tracker_data.json / ledger" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger & C0VIBE transcription log",
    },
  },
  {
    id: "cohere",
    name: "Cohere",
    shortLabel: "Cohere",
    category: "audio",
    unitKind: "tokens",
    envVars: ["COHERE_API_KEY", "CO_API_KEY", "VT_COHERE_API_KEY"],
    c0vibeStorageKeys: ["byok.cohereApiKey", "admin.byok.cohereApiKey", "cohereApiKey"],
    keySwitchGroup: "voice",
    aliases: ["cohere", "cohere-ai", "cohere-transcribe"],
    docsUrl: "https://dashboard.cohere.com/api-keys",
    pricing: { unitKind: "tokens", note: "Model-specific token / transcribe rates via local ledger" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    shortLabel: "HuggingFace",
    category: "audio",
    unitKind: "requests",
    envVars: ["HF_TOKEN", "HUGGINGFACE_TOKEN", "HUGGINGFACE_API_KEY", "VT_HF_API_KEY"],
    c0vibeStorageKeys: ["byok.huggingFaceToken", "admin.byok.huggingFaceToken", "huggingFaceToken"],
    keySwitchGroup: "voice",
    aliases: ["huggingface", "hf", "hugging-face", "huggingface.co"],
    keyPrefix: "hf_",
    docsUrl: "https://huggingface.co/settings/tokens",
    pricing: { unitKind: "requests", note: "Gated model access & Inference API billing via ledger" },
    liveProbe: {
      supported: true,
      mode: "account",
      endpoint: "https://huggingface.co/api/whoami-v2",
      method: "GET",
      authScheme: "bearer",
      responseKind: "huggingface-whoami",
      note: "GET /api/whoami-v2 (token validity & account plan)",
    },
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs",
    shortLabel: "ElevenLabs",
    category: "audio",
    unitKind: "audio_chars",
    envVars: ["ELEVENLABS_API_KEY", "XI_API_KEY", "VT_ELEVENLABS_API_KEY"],
    c0vibeStorageKeys: ["byok.elevenLabsApiKey", "admin.byok.elevenLabsApiKey", "elevenLabsApiKey"],
    keySwitchGroup: "voice",
    aliases: ["elevenlabs", "eleven-labs", "11labs", "elevenlabs.io"],
    keyPrefix: "sk_",
    docsUrl: "https://elevenlabs.io/app/settings/api-keys",
    pricing: { unitKind: "audio_chars", usdPerScale: 0.24, unitScale: 1000, note: "Ref ~$0.24/1k chars (or exact ledger USD)" },
    liveProbe: {
      supported: true,
      mode: "quota",
      endpoint: "https://api.elevenlabs.io/v1/user/subscription",
      method: "GET",
      authScheme: "xi-api-key",
      responseKind: "elevenlabs-subscription",
      note: "GET /v1/user/subscription (character_count / character_limit & tier)",
    },
  },
  {
    id: "fish-audio",
    name: "Fish Audio",
    shortLabel: "Fish Audio",
    category: "audio",
    unitKind: "audio_chars",
    envVars: ["FISH_AUDIO_API_KEY", "FISHAUDIO_API_KEY", "VT_FISH_AUDIO_API_KEY"],
    c0vibeStorageKeys: ["byok.fishAudioApiKey", "admin.byok.fishAudioApiKey", "fishAudioApiKey", "FISH_AUDIO_API_KEY"],
    keySwitchGroup: "voice",
    aliases: ["fish-audio", "fishaudio", "fish.audio", "fish"],
    docsUrl: "https://fish.audio/app/api-keys",
    pricing: { unitKind: "audio_chars", note: "Pay-as-you-go TTS wallet via balance API & local ledger" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.fish.audio/wallet/self/api-credit",
      method: "GET",
      authScheme: "bearer",
      responseKind: "fish-credit",
      note: "GET /wallet/self/api-credit (remaining USD API wallet credit)",
    },
  },
  {
    id: "sunoapi-org",
    name: "Suno (sunoapi.org)",
    shortLabel: "sunoapi.org",
    category: "audio",
    unitKind: "tracks",
    envVars: ["SUNOAPI_ORG_API_KEY", "SUNOAPI_API_KEY", "SUNO_API_KEY", "VT_SUNOAPI_API_KEY"],
    c0vibeStorageKeys: ["byok.sunoapiApiKey", "admin.byok.sunoapiApiKey", "sunoapiApiKey"],
    keySwitchGroup: "voice",
    aliases: ["sunoapi-org", "sunoapi", "suno-api", "sunoapi.org", "suno"],
    docsUrl: "https://docs.sunoapi.org/suno-api/quickstart",
    pricing: { unitKind: "tracks", usdPerScale: 0.055, unitScale: 1, note: "Ref ~$0.055/track (or credit balance delta)" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.sunoapi.org/api/v1/generate/credit",
      method: "GET",
      authScheme: "bearer",
      responseKind: "sunoapi-credit",
      note: "GET /api/v1/generate/credit (remaining sunoapi.org credits)",
    },
  },
  {
    id: "sonauto",
    name: "Sonauto",
    shortLabel: "Sonauto",
    category: "audio",
    unitKind: "tracks",
    envVars: ["SONAUTO_API_KEY", "VT_SONAUTO_API_KEY"],
    c0vibeStorageKeys: ["byok.sonautoApiKey", "admin.byok.sonautoApiKey", "sonautoApiKey"],
    keySwitchGroup: "voice",
    aliases: ["sonauto", "sonauto.ai"],
    docsUrl: "https://sonauto.ai/",
    pricing: { unitKind: "tracks", note: "Song generation tracked via C0Tune & local ledger" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
  {
    id: "mureka",
    name: "Mureka",
    shortLabel: "Mureka",
    category: "audio",
    unitKind: "tracks",
    envVars: ["MUREKA_API_KEY", "VT_MUREKA_API_KEY"],
    c0vibeStorageKeys: ["byok.murekaApiKey", "admin.byok.murekaApiKey", "murekaApiKey"],
    keySwitchGroup: "voice",
    aliases: ["mureka", "mureka.ai"],
    docsUrl: "https://platform.mureka.ai/",
    pricing: { unitKind: "tracks", note: "Exact account billing balance (cents) & local ledger" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.mureka.ai/v1/account/billing",
      method: "GET",
      authScheme: "bearer",
      responseKind: "mureka-billing",
      note: "GET /v1/account/billing (balance in USD cents)",
    },
  },

  // =========================================================================
  // 4. VECTORS & COMMERCE/SHOP (2)
  // =========================================================================
  {
    id: "vectorizer",
    name: "Vectorizer.AI",
    shortLabel: "Vectorizer",
    category: "utility",
    unitKind: "credits",
    envVars: ["VECTORIZER_API_ID", "VECTORIZER_API_KEY", "VT_VECTORIZER_API_ID"],
    secondaryEnvVars: ["VECTORIZER_API_SECRET", "VT_VECTORIZER_API_SECRET"],
    c0vibeStorageKeys: ["byok.vectorizerApiId", "byok.vectorizerApiSecret", "admin.byok.vectorizerApiId", "admin.byok.vectorizerApiSecret"],
    keySwitchGroup: "vectors",
    aliases: ["vectorizer", "vectorizer.ai", "vectorizer-ai"],
    docsUrl: "https://vectorizer.ai/api",
    pricing: { unitKind: "credits", note: "Per-trace credits (X-Credits-Charged header) & account balance" },
    liveProbe: {
      supported: true,
      mode: "balance",
      endpoint: "https://api.vectorizer.ai/api/v1/account",
      method: "GET",
      authScheme: "basic-pair",
      responseKind: "vectorizer-account",
      note: "GET /api/v1/account (HTTP Basic apiId:apiSecret; subscription & credits)",
    },
  },
  {
    id: "better-digital-shop",
    name: "Better Digital Shop",
    shortLabel: "BD Shop",
    category: "utility",
    unitKind: "requests",
    envVars: ["BETTER_DIGITAL_SHOP_API_KEY", "BD_SHOP_AGENT_KEY", "VT_BETTER_DIGITAL_SHOP_API_KEY"],
    secondaryEnvVars: ["BETTER_DIGITAL_SHOP_BASE_URL", "BD_SHOP_BASE_URL"],
    c0vibeStorageKeys: ["byok.betterDigitalShopApiKey", "byok.betterDigitalShopBaseUrl"],
    keySwitchGroup: "shop",
    aliases: ["better-digital-shop", "bd-shop", "c0merch-shop", "betterdigital-shop"],
    docsUrl: "https://c0vibe.app/",
    pricing: { unitKind: "requests", note: "Commerce/merch launch requests tracked via local ledger ($0 API fee)" },
    liveProbe: {
      supported: false,
      mode: "none",
      authScheme: "none",
      note: "no public balance API — tracked via local ledger",
    },
  },
] as const;

export const BYOK_PROVIDER_MAP: ReadonlyMap<string, ByokProviderSpec> = new Map(
  BYOK_PROVIDERS.map((provider) => [provider.id, provider]),
);

const ALIAS_TO_BYOK_ID: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const provider of BYOK_PROVIDERS) {
    map.set(provider.id.toLowerCase(), provider.id);
    for (const alias of provider.aliases) {
      const normalized = alias.trim().toLowerCase();
      if (normalized && !map.has(normalized)) {
        map.set(normalized, provider.id);
      }
    }
  }
  return map;
})();

export function resolveByokProviderId(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return undefined;
  return ALIAS_TO_BYOK_ID.get(cleaned);
}

export function getByokProvider(idOrAlias: string): ByokProviderSpec | undefined {
  const id = resolveByokProviderId(idOrAlias);
  return id ? BYOK_PROVIDER_MAP.get(id) : undefined;
}

export function getByokProvidersByCategory(category: ByokCategory): readonly ByokProviderSpec[] {
  return BYOK_PROVIDERS.filter((provider) => provider.category === category);
}

/**
 * Resolve cost honestly:
 *  - If the ledger carried an explicit USD amount, keep it (`ledger-exact` for ledger/balance_delta, `est` otherwise).
 *  - Else if the provider has a documented reference unit rate AND matching unit, compute an `est`.
 *  - Otherwise NEVER fabricate dollars — return `{ basis: "unpriced" }`.
 */
export function estimateByokCost(input: {
  providerId: string;
  quantity: number;
  rawAmount: number;
  rawUnit: string;
  explicitUsd?: number;
  source?: string;
}): { usd?: number; basis: PricingBasis } {
  if (typeof input.explicitUsd === "number" && Number.isFinite(input.explicitUsd) && input.explicitUsd >= 0) {
    const exactSources = new Set(["ledger", "balance_delta"]);
    return {
      usd: Number(input.explicitUsd.toFixed(6)),
      basis: input.source && exactSources.has(input.source) ? "ledger-exact" : "est",
    };
  }
  const spec = getByokProvider(input.providerId);
  if (!spec || spec.pricing.usdPerScale == null || !spec.pricing.unitScale) {
    return { basis: "unpriced" };
  }
  const unit = input.rawUnit.toLowerCase();
  const unitMatches =
    (spec.pricing.unitKind === "credits" && (unit === "credit" || unit === "credits"))
    || (spec.pricing.unitKind === "images" && (unit === "image" || unit === "images"))
    || (spec.pricing.unitKind === "audio_chars" && (unit === "character" || unit === "characters" || unit === "chars"))
    || (spec.pricing.unitKind === "tracks" && (unit === "track" || unit === "tracks" || unit === "clip" || unit === "clips"));
  if (!unitMatches) {
    return { basis: "unpriced" };
  }
  const amount = input.rawAmount > 0 ? input.rawAmount : input.quantity;
  if (!Number.isFinite(amount) || amount <= 0) {
    return { basis: "unpriced" };
  }
  return {
    usd: Number(((amount / spec.pricing.unitScale) * spec.pricing.usdPerScale).toFixed(6)),
    basis: "est",
  };
}
