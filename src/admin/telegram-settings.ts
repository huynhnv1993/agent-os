import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export const telegramSettingsSchema = z.object({
  version: z.literal(1),
  telegramBotToken: z.string().trim().min(10).max(200).optional(),
  botWakeName: z.string().trim().min(1).max(60).optional(),
  ownerTelegramIds: z.string().trim().max(400).optional(),
  mtprotoEnabled: z.boolean().optional(),
  telegramApiId: z.string().trim().regex(/^\d+$/).max(20).optional(),
  telegramApiHash: z.string().trim().min(8).max(120).optional(),
  telegramSessionString: z.string().trim().min(16).max(4000).optional(),
  updatedAt: z.string().optional(),
});

export type TelegramSettingsRecord = z.infer<typeof telegramSettingsSchema>;

export interface TelegramSettingsView {
  filePath: string;
  hasOverrideFile: boolean;
  updatedAt: string | null;
  hasBotToken: boolean;
  botTokenHint: string;
  botWakeName: string;
  ownerTelegramIds: string;
  mtprotoEnabled: boolean;
  telegramApiId: string;
  hasApiHash: boolean;
  hasSessionString: boolean;
}

export function getTelegramSettingsFilePath(sandboxRoot?: string): string {
  const root = sandboxRoot || process.env.SANDBOX_ROOT || path.join(process.cwd(), "workspace");
  return path.join(root, ".bot", "telegram-settings.json");
}

function maskSecretHint(value: string | undefined): string {
  if (!value) return "Chưa cấu hình";
  if (value.length <= 8) return `Đã lưu (${value.length} ký tự)`;
  return `${value.slice(0, 4)}…${value.slice(-4)} (${value.length} ký tự)`;
}

export function loadTelegramSettingsFile(sandboxRoot?: string): TelegramSettingsRecord | null {
  const filePath = getTelegramSettingsFilePath(sandboxRoot);
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    const parsed = telegramSettingsSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function applyTelegramSettingsOverrides(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const saved = loadTelegramSettingsFile(env.SANDBOX_ROOT);
  if (!saved) return env;
  const merged: NodeJS.ProcessEnv = { ...env };
  if (saved.telegramBotToken) merged.TELEGRAM_BOT_TOKEN = saved.telegramBotToken;
  if (saved.botWakeName) merged.BOT_WAKE_NAME = saved.botWakeName;
  if (saved.ownerTelegramIds !== undefined && saved.ownerTelegramIds !== "") {
    merged.OWNER_TELEGRAM_IDS = saved.ownerTelegramIds;
  }
  if (typeof saved.mtprotoEnabled === "boolean") {
    merged.MTPROTO_ENABLED = saved.mtprotoEnabled ? "true" : "false";
  }
  if (saved.telegramApiId) merged.TELEGRAM_API_ID = saved.telegramApiId;
  if (saved.telegramApiHash) merged.TELEGRAM_API_HASH = saved.telegramApiHash;
  if (saved.telegramSessionString) merged.TELEGRAM_SESSION_STRING = saved.telegramSessionString;
  return merged;
}

export function saveTelegramSettingsUpdate(
  patch: Partial<Omit<TelegramSettingsRecord, "version" | "updatedAt">>,
  sandboxRoot?: string,
): TelegramSettingsRecord {
  const existing = loadTelegramSettingsFile(sandboxRoot);
  const next: TelegramSettingsRecord = {
    version: 1,
    ...(existing?.telegramBotToken ? { telegramBotToken: existing.telegramBotToken } : {}),
    ...(existing?.botWakeName ? { botWakeName: existing.botWakeName } : {}),
    ...(existing?.ownerTelegramIds !== undefined ? { ownerTelegramIds: existing.ownerTelegramIds } : {}),
    ...(typeof existing?.mtprotoEnabled === "boolean" ? { mtprotoEnabled: existing.mtprotoEnabled } : {}),
    ...(existing?.telegramApiId ? { telegramApiId: existing.telegramApiId } : {}),
    ...(existing?.telegramApiHash ? { telegramApiHash: existing.telegramApiHash } : {}),
    ...(existing?.telegramSessionString ? { telegramSessionString: existing.telegramSessionString } : {}),
    updatedAt: new Date().toISOString(),
  };

  if (patch.telegramBotToken) next.telegramBotToken = patch.telegramBotToken.trim();
  if (patch.botWakeName) next.botWakeName = patch.botWakeName.trim();
  if (patch.ownerTelegramIds !== undefined) next.ownerTelegramIds = patch.ownerTelegramIds.trim();
  if (typeof patch.mtprotoEnabled === "boolean") next.mtprotoEnabled = patch.mtprotoEnabled;
  if (patch.telegramApiId) next.telegramApiId = patch.telegramApiId.trim();
  if (patch.telegramApiHash) next.telegramApiHash = patch.telegramApiHash.trim();
  if (patch.telegramSessionString) next.telegramSessionString = patch.telegramSessionString.trim();

  const validated = telegramSettingsSchema.parse(next);
  const filePath = getTelegramSettingsFilePath(sandboxRoot);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(validated, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
  return validated;
}

export function resetTelegramSettingsFile(sandboxRoot?: string): void {
  const filePath = getTelegramSettingsFilePath(sandboxRoot);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

export function buildTelegramSettingsView(sandboxRoot?: string): TelegramSettingsView {
  const saved = loadTelegramSettingsFile(sandboxRoot);
  const effectiveToken = saved?.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN || "";
  const effectiveHash = saved?.telegramApiHash || process.env.TELEGRAM_API_HASH || "";
  const effectiveSession = saved?.telegramSessionString || process.env.TELEGRAM_SESSION_STRING || "";
  const effectiveMtproto =
    typeof saved?.mtprotoEnabled === "boolean"
      ? saved.mtprotoEnabled
      : (process.env.MTPROTO_ENABLED || "false").toLowerCase() === "true";

  return {
    filePath: ".bot/telegram-settings.json",
    hasOverrideFile: Boolean(saved),
    updatedAt: saved?.updatedAt ?? null,
    hasBotToken: Boolean(effectiveToken),
    botTokenHint: maskSecretHint(effectiveToken),
    botWakeName: saved?.botWakeName || process.env.BOT_WAKE_NAME || "Agent OS",
    ownerTelegramIds: saved?.ownerTelegramIds ?? process.env.OWNER_TELEGRAM_IDS ?? "",
    mtprotoEnabled: effectiveMtproto,
    telegramApiId: saved?.telegramApiId || process.env.TELEGRAM_API_ID || "",
    hasApiHash: Boolean(effectiveHash),
    hasSessionString: Boolean(effectiveSession),
  };
}

export async function testTelegramBotToken(
  tokenOverride?: string,
  sandboxRoot?: string,
): Promise<{
  ok: boolean;
  botId?: number | undefined;
  username?: string | undefined;
  firstName?: string | undefined;
  error?: string | undefined;
}> {
  const saved = loadTelegramSettingsFile(sandboxRoot);
  const token = tokenOverride?.trim() || saved?.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN || "";
  if (!token) {
    return { ok: false, error: "Chưa có Bot Token để kiểm tra." };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      description?: string;
      result?: { id?: number; username?: string; first_name?: string };
    };
    if (!res.ok || !data.ok || !data.result) {
      return { ok: false, error: data.description || `Telegram API trả về HTTP ${res.status}` };
    }
    return {
      ok: true,
      botId: data.result.id,
      username: data.result.username,
      firstName: data.result.first_name,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Lỗi kết nối Telegram API." };
  }
}
