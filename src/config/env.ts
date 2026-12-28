import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";
import { applyTelegramSettingsOverrides } from "../admin/telegram-settings.js";
import { loadAccountArchiveConfig, type AccountArchiveConfig } from "./account-archive.js";

dotenv.config();

const parseIdSet = (raw: string | undefined): Set<number> => {
  const result = new Set<number>();
  if (!raw || !raw.trim()) {
    return result;
  }
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
      throw new Error(`Invalid Telegram numeric ID in configuration: "${trimmed}"`);
    }
    result.add(parsed);
  }
  return result;
};

const parseStringSet = (raw: string | undefined): Set<string> => {
  const result = new Set<string>();
  if (!raw || !raw.trim()) {
    return result;
  }
  for (const part of raw.split(",")) {
    const cleaned = part.trim().replace(/^@/, "").toLowerCase();
    if (cleaned) result.add(cleaned);
  }
  return result;
};

const parseBool = (raw: string | undefined, defaultValue: boolean): boolean => {
  if (raw === undefined || raw.trim() === "") return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  throw new Error(`Invalid boolean value: "${raw}"`);
};

const rawEnvSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().min(10, "TELEGRAM_BOT_TOKEN is required (get it from @BotFather)"),
  BOT_WAKE_NAME: z.string().trim().min(1).default("Cục Súc"),
  OWNER_TELEGRAM_IDS: z.string().optional(),
  ALLOWED_GROUP_IDS: z.string().optional(),
  DISABLED_GROUP_IDS: z.string().optional(),
  SANDBOX_ROOT: z.string().trim().min(1).default("./workspace"),
  MAX_TEXT_FILE_BYTES: z.coerce.number().int().positive().max(5 * 1024 * 1024).default(524_288),
  AI_CLI_PROVIDER: z
    .enum(["agy", "agy-bridge", "openai-compatible", "gemini", "gemini-api", "codex", "claude"])
    .optional(),
  AGY_BRIDGE_URL: z.string().trim().url().default("http://host.docker.internal:18923"),
  AGY_BRIDGE_TOKEN: z.string().trim().optional(),
  AGY_BRIDGE_PORT: z.coerce.number().int().min(1024).max(65535).default(18923),
  MAX_MEDIA_DOWNLOAD_MB: z.coerce.number().int().min(5).max(500).default(100),
  GEMINI_API_KEY: z.string().trim().optional(),
  AI_CLI_MODEL: z
    .string()
    .trim()
    .optional()
    .refine(
      (val) => !val || /^[a-zA-Z0-9._:/-]+$/.test(val),
      "AI_CLI_MODEL contains invalid characters",
    ),
  AI_CLI_BIN: z.string().trim().optional(),
  AI_CLI_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(300_000).default(120_000),
  AI_MAX_TOOL_ROUNDS: z.coerce.number().int().min(1).max(10).default(6),
  AI_TURN_BUDGET_MS: z.coerce.number().int().min(10_000).max(300_000).default(120_000),
  AI_ALLOW_ADMIN_ACTIONS: z.string().optional(),
  MEMBER_COOLDOWN_SECONDS: z.coerce.number().int().min(0).max(3600).default(8),
  ADMIN_CACHE_TTL_SECONDS: z.coerce.number().int().min(1).max(300).default(30),
  AUTO_SUMMARY_ENABLED: z.string().optional(),
  AUTO_SUMMARY_MIN_MESSAGES: z.coerce.number().int().min(3).max(500).default(20),
  AUTO_SUMMARY_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  MEMORY_COMPACT_MAX_CHARS: z.coerce.number().int().min(2000).max(100_000).default(12_000),
  MTPROTO_ENABLED: z.string().optional(),
  TELEGRAM_API_ID: z.string().trim().optional(),
  TELEGRAM_API_HASH: z.string().trim().optional(),
  TELEGRAM_SESSION_STRING: z.string().trim().optional(),
  WATCHED_BOT_USERNAMES: z.string().optional().default("dndvn_bot"),
  BOT_OBSERVER_MODE: z.enum(["observe_only", "reply_with_cap"]).default("reply_with_cap"),
  MAX_CONSECUTIVE_BOT_REPLIES: z.coerce.number().int().min(0).max(10).default(2),
  BOT_TO_BOT_COOLDOWN_SECONDS: z.coerce.number().int().min(1).max(3600).default(15),
  AMBIENT_COOLDOWN_SECONDS: z.coerce.number().int().min(10).max(3600).default(90),
  REQUIRE_BOT_ADMIN_TO_PUBLISH: z.string().optional(),
  IMAGE_GEN_PROVIDER: z.enum(["agy", "agy-bridge", "pollinations", "openai"]).default("agy"),
  OPENAI_BASE_URL: z.string().trim().url().default("https://api.openai.com/v1"),
  OPENAI_API_KEY: z.string().trim().optional(),
  OPENAI_IMAGE_MODEL: z.string().trim().min(1).default("gpt-image-1"),
  OPENAI_IMAGE_QUALITY: z.enum(["low", "medium", "high"]).default("medium"),
  OPENAI_CHAT_MODEL: z.string().trim().min(1).default("gpt-6-astra"),
  AI_FAILOVER_ENABLED: z.string().optional(),
  AI_FAST_PROVIDER: z.enum(["auto", "primary", "proxy"]).default("auto"),
  AI_BALANCED_PROVIDER: z.enum(["auto", "primary", "proxy"]).default("auto"),
  AI_REASONING_PROVIDER: z.enum(["auto", "primary", "proxy"]).default("auto"),
  LOCAL_WHISPER_MODEL: z.string().trim().min(3).default("huuquyet/PhoWhisper-small"),
  LOCAL_FACE_MODEL: z.enum(["antelopev2", "buffalo_sc"]).default("antelopev2"),
  EXPRESS_REACTION_COOLDOWN_SECONDS: z.coerce.number().int().min(5).max(3600).default(45),
  DEFAULT_STICKER_PACKS: z.string().trim().default("HotCherry,UtyaDuck,AnimatedEmojies"),
  GIPHY_API_KEY: z.string().trim().optional(),
  TENOR_API_KEY: z.string().trim().optional(),
});

export type ImageGenProviderName = "agy" | "agy-bridge" | "pollinations" | "openai";

export type AiCliProviderName =
  | "agy"
  | "agy-bridge"
  | "openai-compatible"
  | "gemini"
  | "gemini-api"
  | "codex"
  | "claude";
export type AiTierProviderRoute = "auto" | "primary" | "proxy";

export interface AppConfig {
  telegramBotToken: string;
  botWakeName: string;
  ownerTelegramIds: Set<number>;
  allowedGroupIds: Set<number>;
  disabledGroupIds?: Set<number> | undefined;
  sandboxRoot: string;
  maxTextFileBytes: number;
  aiCliProvider: AiCliProviderName;
  agyBridgeUrl: string;
  agyBridgeToken: string | undefined;
  agyBridgePort: number;
  maxMediaDownloadMb: number;
  geminiApiKey: string | undefined;
  aiCliModel: string | undefined;
  aiCliBin: string | undefined;
  aiCliTimeoutMs: number;
  aiMaxToolRounds?: number;
  aiTurnBudgetMs?: number;
  aiAllowAdminActions: boolean;
  memberCooldownMs: number;
  adminCacheTtlMs: number;
  autoSummaryEnabled: boolean;
  autoSummaryMinMessages: number;
  autoSummaryIntervalMs: number;
  memoryCompactMaxChars: number;
  mtprotoEnabled: boolean;
  accountArchive?: AccountArchiveConfig;
  telegramApiId: number | undefined;
  telegramApiHash: string | undefined;
  telegramSessionString: string | undefined;
  watchedBotUsernames: Set<string>;
  botObserverMode: "observe_only" | "reply_with_cap";
  maxConsecutiveBotReplies: number;
  botToBotCooldownMs: number;
  ambientCooldownMs: number;
  requireBotAdminToPublish: boolean;
  imageGenProvider: ImageGenProviderName;
  openaiBaseUrl: string;
  openaiApiKey: string | undefined;
  openaiImageModel: string;
  openaiImageQuality: "low" | "medium" | "high";
  openaiChatModel: string;
  aiFailoverEnabled: boolean;
  aiFastProvider: AiTierProviderRoute;
  aiBalancedProvider: AiTierProviderRoute;
  aiReasoningProvider: AiTierProviderRoute;
  localWhisperModel: string;
  localFaceModel: "antelopev2" | "buffalo_sc";
  expressReactionCooldownMs: number;
  defaultStickerPacks: string[];
  giphyApiKey: string | undefined;
  tenorApiKey: string | undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const effectiveEnv = env === process.env ? applyTelegramSettingsOverrides(env) : env;
  const parsed = rawEnvSchema.safeParse(effectiveEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Configuration validation failed:\n${details}`);
  }

  const data = parsed.data;
  const resolvedAiCliProvider: AiCliProviderName =
    data.AI_CLI_PROVIDER ?? (data.AGY_BRIDGE_URL ? "agy-bridge" : "agy");
  if (resolvedAiCliProvider === "gemini-api" && !data.GEMINI_API_KEY) {
    throw new Error(
      "Configuration validation failed:\n  - GEMINI_API_KEY: Bắt buộc khi AI_CLI_PROVIDER=gemini-api (lấy miễn phí tại https://aistudio.google.com/apikey)",
    );
  }
  if (resolvedAiCliProvider === "openai-compatible" && !data.OPENAI_API_KEY) {
    throw new Error(
      "Configuration validation failed:\n  - OPENAI_API_KEY: Bắt buộc khi AI_CLI_PROVIDER=openai-compatible (có thể đặt 'ollama' nếu chạy model local).",
    );
  }

  const mtprotoEnabled = parseBool(data.MTPROTO_ENABLED, false);
  const accountArchive = loadAccountArchiveConfig(env);
  if (accountArchive.enabled && !mtprotoEnabled) throw new Error("ACCOUNT_ARCHIVE_ENABLED requires MTPROTO_ENABLED=true");
  const telegramApiId = data.TELEGRAM_API_ID ? Number(data.TELEGRAM_API_ID) : undefined;
  if (mtprotoEnabled) {
    if (!telegramApiId || !Number.isSafeInteger(telegramApiId) || telegramApiId <= 0) {
      throw new Error(
        "Configuration validation failed:\n  - TELEGRAM_API_ID: Bắt buộc là số nguyên dương khi MTPROTO_ENABLED=true (lấy tại https://my.telegram.org)",
      );
    }
    if (!data.TELEGRAM_API_HASH) {
      throw new Error(
        "Configuration validation failed:\n  - TELEGRAM_API_HASH: Bắt buộc khi MTPROTO_ENABLED=true (lấy tại https://my.telegram.org)",
      );
    }
    if (!data.TELEGRAM_SESSION_STRING) {
      throw new Error(
        "Configuration validation failed:\n  - TELEGRAM_SESSION_STRING: Bắt buộc khi MTPROTO_ENABLED=true (chạy `npm run auth:observer` để tạo)",
      );
    }
  }

  if (data.IMAGE_GEN_PROVIDER === "openai" && !data.OPENAI_API_KEY) {
    throw new Error(
      "Configuration validation failed:\n  - OPENAI_API_KEY: Bắt buộc khi IMAGE_GEN_PROVIDER=openai (lấy tại https://platform.openai.com/api-keys)",
    );
  }

  return {
    telegramBotToken: data.TELEGRAM_BOT_TOKEN,
    botWakeName: data.BOT_WAKE_NAME,
    ownerTelegramIds: parseIdSet(data.OWNER_TELEGRAM_IDS),
    allowedGroupIds: parseIdSet(data.ALLOWED_GROUP_IDS),
    disabledGroupIds: parseIdSet(data.DISABLED_GROUP_IDS),
    sandboxRoot: path.resolve(data.SANDBOX_ROOT),
    maxTextFileBytes: data.MAX_TEXT_FILE_BYTES,
    aiCliProvider: resolvedAiCliProvider,
    agyBridgeUrl: data.AGY_BRIDGE_URL.replace(/\/+$/, ""),
    agyBridgeToken: data.AGY_BRIDGE_TOKEN || undefined,
    agyBridgePort: data.AGY_BRIDGE_PORT,
    maxMediaDownloadMb: data.MAX_MEDIA_DOWNLOAD_MB,
    geminiApiKey: data.GEMINI_API_KEY || undefined,
    aiCliModel: data.AI_CLI_MODEL || undefined,
    aiCliBin: data.AI_CLI_BIN || undefined,
    aiCliTimeoutMs: data.AI_CLI_TIMEOUT_MS,
    aiMaxToolRounds: data.AI_MAX_TOOL_ROUNDS,
    aiTurnBudgetMs: data.AI_TURN_BUDGET_MS,
    aiAllowAdminActions: parseBool(data.AI_ALLOW_ADMIN_ACTIONS, true),
    memberCooldownMs: data.MEMBER_COOLDOWN_SECONDS * 1000,
    adminCacheTtlMs: data.ADMIN_CACHE_TTL_SECONDS * 1000,
    autoSummaryEnabled: parseBool(data.AUTO_SUMMARY_ENABLED, true),
    autoSummaryMinMessages: data.AUTO_SUMMARY_MIN_MESSAGES,
    autoSummaryIntervalMs: data.AUTO_SUMMARY_INTERVAL_MINUTES * 60_000,
    memoryCompactMaxChars: data.MEMORY_COMPACT_MAX_CHARS,
    mtprotoEnabled,
    accountArchive,
    telegramApiId,
    telegramApiHash: data.TELEGRAM_API_HASH || undefined,
    telegramSessionString: data.TELEGRAM_SESSION_STRING || undefined,
    watchedBotUsernames: parseStringSet(data.WATCHED_BOT_USERNAMES),
    botObserverMode: data.BOT_OBSERVER_MODE,
    maxConsecutiveBotReplies: data.MAX_CONSECUTIVE_BOT_REPLIES,
    botToBotCooldownMs: data.BOT_TO_BOT_COOLDOWN_SECONDS * 1000,
    ambientCooldownMs: data.AMBIENT_COOLDOWN_SECONDS * 1000,
    requireBotAdminToPublish: parseBool(data.REQUIRE_BOT_ADMIN_TO_PUBLISH, true),
    imageGenProvider: data.IMAGE_GEN_PROVIDER,
    openaiBaseUrl: data.OPENAI_BASE_URL.replace(/\/+$/, ""),
    openaiApiKey: data.OPENAI_API_KEY || undefined,
    openaiImageModel: data.OPENAI_IMAGE_MODEL,
    openaiImageQuality: data.OPENAI_IMAGE_QUALITY,
    openaiChatModel: data.OPENAI_CHAT_MODEL,
    aiFailoverEnabled: parseBool(data.AI_FAILOVER_ENABLED, true),
    aiFastProvider: data.AI_FAST_PROVIDER,
    aiBalancedProvider: data.AI_BALANCED_PROVIDER,
    aiReasoningProvider: data.AI_REASONING_PROVIDER,
    localWhisperModel: data.LOCAL_WHISPER_MODEL,
    localFaceModel: data.LOCAL_FACE_MODEL,
    expressReactionCooldownMs: data.EXPRESS_REACTION_COOLDOWN_SECONDS * 1000,
    defaultStickerPacks: data.DEFAULT_STICKER_PACKS.split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    giphyApiKey: data.GIPHY_API_KEY || undefined,
    tenorApiKey: data.TENOR_API_KEY || undefined,
  };
}
