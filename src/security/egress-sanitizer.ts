import os from "node:os";
import type { AppConfig } from "../config/env.js";
import { redactSensitiveText } from "./pii-redactor.js";

const SENSITIVE_CHILD_ENV_KEYS = new Set([
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_API_ID",
  "TELEGRAM_API_HASH",
  "TELEGRAM_SESSION_STRING",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_CHAT_MODEL",
  "OPENAI_IMAGE_MODEL",
  "OPENAI_IMAGE_QUALITY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GIPHY_API_KEY",
  "TENOR_API_KEY",
  "OWNER_TELEGRAM_IDS",
  "ALLOWED_GROUP_IDS",
  "WATCHED_BOT_USERNAMES",
]);

const SENSITIVE_CHILD_ENV_PREFIXES = [
  "TELEGRAM_",
  "OPENAI_",
  "ANTHROPIC_",
  "GIPHY_",
  "TENOR_",
];

/**
 * Produces a sanitized child-process environment for spawning external AI CLIs
 * (`agy acp`, `gemini`, `codex`, `claude`) so bot tokens, MTProto sessions, and
 * third-party API keys are NEVER inherited by the AI subprocess.
 */
export function buildSafeChildEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const safe: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (SENSITIVE_CHILD_ENV_KEYS.has(upper)) continue;
    if (SENSITIVE_CHILD_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
    safe[key] = value;
  }
  safe.NO_COLOR = "1";
  safe.FORCE_COLOR = "0";
  return safe;
}

export interface EgressSanitizerOptions {
  secrets?: Array<{ value: string | undefined; placeholder: string }>;
  localRootPaths?: Array<string | undefined>;
}

const HOST_PATH_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  // Antigravity / Gemini internal brain & config paths
  {
    pattern: /[A-Za-z]:[\\/][^\s"'`<>|]*?\.gemini[\\/][^\s"'`<>|]+/gi,
    replacement: "[INTERNAL_PATH]",
  },
  // Windows user home paths (e.g. C:\Users\Name\... or c:/Users/Name/...)
  {
    pattern: /[A-Za-z]:[\\/]Users[\\/][^\\/\s"'`<>|]+(?:[\\/][^\s"'`<>|]*)?/gi,
    replacement: "[LOCAL_PATH]",
  },
  // POSIX user home paths (/Users/name/... or /home/name/...)
  {
    pattern: /\/(?:Users|home)\/[^/\s"'`<>|]+(?:\/[^\s"'`<>|]*)?/g,
    replacement: "[LOCAL_PATH]",
  },
];

const INTERNAL_BOT_PATH_PATTERN = /\.bot[\\/][A-Za-z0-9._\\/-]+/g;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Global Outbound Egress Firewall:
 * Runs on every outgoing Telegram reply, scheduled message, error string, and metric error
 * to guarantee runtime secrets, bot tokens, proxy URLs, and host filesystem paths never leak.
 */
export class EgressSanitizer {
  private readonly exactReplacements: Array<{ regex: RegExp; placeholder: string }> = [];
  private readonly localPathRegexes: RegExp[] = [];

  constructor(options: EgressSanitizerOptions = {}) {
    for (const entry of options.secrets ?? []) {
      const raw = entry.value?.trim();
      if (!raw || raw.length < 6) continue;
      this.exactReplacements.push({
        regex: new RegExp(escapeRegExp(raw), "gi"),
        placeholder: entry.placeholder,
      });
      const encoded = encodeURIComponent(raw);
      if (encoded !== raw && encoded.length >= 8) {
        this.exactReplacements.push({
          regex: new RegExp(escapeRegExp(encoded), "gi"),
          placeholder: entry.placeholder,
        });
      }
    }

    const roots = new Set<string>();
    for (const p of options.localRootPaths ?? []) {
      const trimmed = p?.trim();
      if (trimmed && trimmed.length >= 4) {
        roots.add(trimmed);
        roots.add(trimmed.replaceAll("\\", "/"));
        roots.add(trimmed.replaceAll("/", "\\"));
      }
    }
    const home = os.homedir();
    if (home && home.length >= 4) {
      roots.add(home);
      roots.add(home.replaceAll("\\", "/"));
      roots.add(home.replaceAll("/", "\\"));
    }

    // Longest paths first so nested sandbox root matches before home dir
    const sortedRoots = [...roots].sort((a, b) => b.length - a.length);
    for (const root of sortedRoots) {
      this.localPathRegexes.push(
        new RegExp(`${escapeRegExp(root)}(?:[\\\\/][^\\s"'\`<>|]*)?`, "gi"),
      );
    }
  }

  public static fromAppConfig(config: AppConfig, sandboxRootDir?: string): EgressSanitizer {
    const proxyHost = (() => {
      try {
        const u = new URL(config.openaiBaseUrl);
        return u.hostname !== "api.openai.com" ? config.openaiBaseUrl : undefined;
      } catch {
        return undefined;
      }
    })();

    return new EgressSanitizer({
      secrets: [
        { value: config.telegramBotToken, placeholder: "[REDACTED_TG_TOKEN]" },
        { value: config.telegramApiHash, placeholder: "[REDACTED_TG_HASH]" },
        { value: config.telegramSessionString, placeholder: "[REDACTED_TG_SESSION]" },
        { value: config.agyBridgeToken, placeholder: "[REDACTED_BRIDGE_TOKEN]" },
        { value: config.openaiApiKey, placeholder: "[REDACTED_API_KEY]" },
        { value: proxyHost, placeholder: "[INTERNAL_API_ENDPOINT]" },
        { value: config.geminiApiKey, placeholder: "[REDACTED_GOOGLE_KEY]" },
        { value: config.giphyApiKey, placeholder: "[REDACTED_API_KEY]" },
        { value: config.tenorApiKey, placeholder: "[REDACTED_API_KEY]" },
      ],
      localRootPaths: [sandboxRootDir, config.sandboxRoot, process.cwd()],
    });
  }

  public sanitize(
    rawText: string,
    options: { allowLocalPaths?: boolean; stripInternalBotPaths?: boolean } = {},
  ): string {
    if (!rawText) return rawText;
    let text = rawText;

    // 1. Exact runtime secret masking (highest priority)
    for (const item of this.exactReplacements) {
      text = text.replace(item.regex, item.placeholder);
    }

    // 2. Pattern-based secret & PII masking (tokens, API keys, JWT, PEM, cards, Telegram URLs)
    text = redactSensitiveText(text).text;

    // 3. Host filesystem paths masking (unless explicitly permitted for Owner DM diagnostics)
    if (!options.allowLocalPaths) {
      for (const re of this.localPathRegexes) {
        text = text.replace(re, "[LOCAL_PATH]");
      }
      for (const rule of HOST_PATH_PATTERNS) {
        text = text.replace(rule.pattern, rule.replacement);
      }
    }

    // 4. Optional stripping of internal `.bot/...` paths (e.g. error messages)
    if (options.stripInternalBotPaths) {
      text = text.replace(INTERNAL_BOT_PATH_PATTERN, "[INTERNAL_STORE]");
    }

    // 5. Strip leaked internal tool-router guidance lines echoed by chat-tuned models
    text = text
      .replace(/^(?:\s*[-*]?\s*)?(?:Lưu ý về công cụ|TRA CỨU & ĐỒNG BỘ LỊCH SỬ|KHOANH VÙNG & CHÚ THÍCH):.*$/gim, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    return text;
  }

  public sanitizeError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    return this.sanitize(raw, { allowLocalPaths: false, stripInternalBotPaths: true });
  }
}
