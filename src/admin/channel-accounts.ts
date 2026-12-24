import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  SUPPORTED_PLATFORMS,
  getBotRoot,
  sanitizeSegment,
  type ChannelPlatform,
} from "../core/tenant-paths.js";
import {
  buildTelegramSettingsView,
  saveTelegramSettingsUpdate,
  testTelegramBotToken,
} from "./telegram-settings.js";

const channelMetaSchema = z.object({
  version: z.literal(1),
  platform: z.enum(SUPPORTED_PLATFORMS),
  accountId: z.string().trim().min(1).max(80),
  displayName: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  publicFields: z.record(z.string(), z.string()),
  updatedAt: z.string(),
});

export type ChannelAccountMeta = z.infer<typeof channelMetaSchema>;

export interface ChannelAccountView {
  key: string;
  platform: ChannelPlatform;
  accountId: string;
  displayName: string;
  enabled: boolean;
  mode: "isolated" | "legacy";
  groupCount: number;
  memberCount: number;
  publicFields: Record<string, string>;
  secretStatus: Record<string, { present: boolean; hint: string }>;
  updatedAt: string | null;
}

const SECRET_KEYS_BY_PLATFORM: Record<ChannelPlatform, string[]> = {
  telegram: ["botToken", "apiHash", "sessionString"],
  zalo: ["secretKey", "accessToken", "refreshToken"],
  whatsapp: ["accessToken", "verifyToken"],
  discord: ["botToken"],
  slack: ["botToken", "signingSecret"],
  web: ["apiKey"],
};

function maskSecret(val: string | undefined): { present: boolean; hint: string } {
  if (!val) return { present: false, hint: "Chưa cấu hình" };
  if (val.length <= 8) return { present: true, hint: `Đã lưu (${val.length} ký tự)` };
  return { present: true, hint: `${val.slice(0, 4)}…${val.slice(-4)} (${val.length} ký tự)` };
}

function countSubdirs(dir: string): number {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).length;
  } catch {
    return 0;
  }
}

function accountDir(platform: ChannelPlatform, accountId: string, sandboxRoot?: string): string {
  return path.join(getBotRoot(sandboxRoot), "channels", platform, sanitizeSegment(accountId));
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath: string, data: unknown, mode = 0o600): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode });
  fs.renameSync(tmp, filePath);
}

export function listChannelAccounts(sandboxRoot?: string): ChannelAccountView[] {
  const botRoot = getBotRoot(sandboxRoot);
  const channelsRoot = path.join(botRoot, "channels");
  const views: ChannelAccountView[] = [];

  if (fs.existsSync(channelsRoot)) {
    for (const pEntry of fs.readdirSync(channelsRoot, { withFileTypes: true })) {
      if (!pEntry.isDirectory()) continue;
      if (!(SUPPORTED_PLATFORMS as readonly string[]).includes(pEntry.name)) continue;
      const platform = pEntry.name as ChannelPlatform;
      const pDir = path.join(channelsRoot, platform);
      for (const aEntry of fs.readdirSync(pDir, { withFileTypes: true })) {
        if (!aEntry.isDirectory()) continue;
        const aDir = path.join(pDir, aEntry.name);
        const meta = readJsonSafe<ChannelAccountMeta>(path.join(aDir, "channel.json"));
        const creds = readJsonSafe<Record<string, string>>(path.join(aDir, "credentials.json")) ?? {};
        const secretStatus: Record<string, { present: boolean; hint: string }> = {};
        for (const sk of SECRET_KEYS_BY_PLATFORM[platform]) {
          secretStatus[sk] = maskSecret(creds[sk]);
        }
        views.push({
          key: `${platform}:${aEntry.name}`,
          platform,
          accountId: aEntry.name,
          displayName: meta?.displayName || `${platform.toUpperCase()} (${aEntry.name})`,
          enabled: meta?.enabled ?? true,
          mode: "isolated",
          groupCount: countSubdirs(path.join(aDir, "groups")),
          memberCount: countSubdirs(path.join(aDir, "members")),
          publicFields: meta?.publicFields ?? {},
          secretStatus,
          updatedAt: meta?.updatedAt ?? null,
        });
      }
    }
  }

  // Always expose legacy Telegram account if no isolated Telegram account has replaced it
  const hasIsolatedTelegram = views.some((v) => v.platform === "telegram");
  if (!hasIsolatedTelegram && (fs.existsSync(path.join(botRoot, "groups")) || fs.existsSync(path.join(botRoot, "members")))) {
    let legacyAccountId = "default";
    const archiveRoot = path.join(botRoot, "account-archive");
    if (fs.existsSync(archiveRoot)) {
      const dirs = fs.readdirSync(archiveRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
      if (dirs[0]) legacyAccountId = dirs[0].name;
    }
    const tgView = buildTelegramSettingsView(sandboxRoot);
    const groupCount = countSubdirs(path.join(botRoot, "groups"));
    const memberCount = countSubdirs(path.join(botRoot, "members"));
    views.unshift(
      {
        key: "telegram:bot:default",
        platform: "telegram",
        accountId: "bot-default",
        displayName: tgView.botWakeName || "Telegram Bot",
        enabled: true,
        mode: "legacy",
        groupCount,
        memberCount,
        publicFields: {
          role: "bot",
          botWakeName: tgView.botWakeName,
          ownerTelegramIds: tgView.ownerTelegramIds,
        },
        secretStatus: {
          botToken: { present: tgView.hasBotToken, hint: tgView.botTokenHint },
        },
        updatedAt: tgView.updatedAt,
      },
      {
        key: `telegram:mtproto:${legacyAccountId}`,
        platform: "telegram",
        accountId: legacyAccountId,
        displayName: "MTProto Observer",
        enabled: tgView.mtprotoEnabled,
        mode: "legacy",
        groupCount,
        memberCount,
        publicFields: {
          role: "mtproto",
          mtprotoEnabled: tgView.mtprotoEnabled ? "true" : "false",
          telegramApiId: tgView.telegramApiId,
        },
        secretStatus: {
          apiHash: { present: tgView.hasApiHash, hint: tgView.hasApiHash ? "Đã cấu hình" : "Chưa cấu hình" },
          sessionString: { present: tgView.hasSessionString, hint: tgView.hasSessionString ? "Đã cấu hình" : "Chưa cấu hình" },
        },
        updatedAt: tgView.updatedAt,
      },
    );
  }

  return views;
}

export function upsertChannelAccount(
  input: {
    platform: ChannelPlatform;
    accountId: string;
    displayName: string;
    enabled?: boolean | undefined;
    mode?: "isolated" | "legacy" | undefined;
    publicFields?: Record<string, string> | undefined;
    secrets?: Record<string, string> | undefined;
  },
  sandboxRoot?: string,
): ChannelAccountView {
  const safeId = sanitizeSegment(input.accountId);
  const publicFields = input.publicFields ?? {};
  const secrets = input.secrets ?? {};

  // Updating the active legacy Telegram account routes through telegram-settings.json (safe zero-downtime)
  if (input.platform === "telegram" && input.mode === "legacy") {
    saveTelegramSettingsUpdate(
      {
        ...(secrets.botToken?.trim() ? { telegramBotToken: secrets.botToken.trim() } : {}),
        ...(publicFields.botWakeName?.trim() ? { botWakeName: publicFields.botWakeName.trim() } : {}),
        ...(publicFields.ownerTelegramIds !== undefined ? { ownerTelegramIds: publicFields.ownerTelegramIds.trim() } : {}),
        ...(publicFields.mtprotoEnabled !== undefined
          ? { mtprotoEnabled: publicFields.mtprotoEnabled === "true" }
          : {}),
        ...(publicFields.telegramApiId?.trim() ? { telegramApiId: publicFields.telegramApiId.trim() } : {}),
        ...(secrets.apiHash?.trim() ? { telegramApiHash: secrets.apiHash.trim() } : {}),
        ...(secrets.sessionString?.trim() ? { telegramSessionString: secrets.sessionString.trim() } : {}),
      },
      sandboxRoot,
    );
    const isMtproto = publicFields.role === "mtproto" || input.accountId !== "bot-default";
    const updated =
      listChannelAccounts(sandboxRoot).find(
        (a) =>
          a.platform === "telegram" &&
          a.mode === "legacy" &&
          (isMtproto ? a.publicFields.role === "mtproto" : a.publicFields.role === "bot"),
      ) ?? listChannelAccounts(sandboxRoot).find((a) => a.platform === "telegram" && a.mode === "legacy");
    if (!updated) throw new Error("Không tìm thấy tài khoản Telegram legacy sau khi lưu.");
    return updated;
  }

  const aDir = accountDir(input.platform, safeId, sandboxRoot);
  const metaPath = path.join(aDir, "channel.json");
  const credPath = path.join(aDir, "credentials.json");

  const existingMeta = readJsonSafe<ChannelAccountMeta>(metaPath);
  const existingCreds = readJsonSafe<Record<string, string>>(credPath) ?? {};

  const nextCreds: Record<string, string> = { ...existingCreds };
  for (const sk of SECRET_KEYS_BY_PLATFORM[input.platform]) {
    const incoming = secrets[sk]?.trim();
    if (incoming) nextCreds[sk] = incoming;
  }

  const nextMeta: ChannelAccountMeta = {
    version: 1,
    platform: input.platform,
    accountId: safeId,
    displayName: input.displayName.trim() || `${input.platform} (${safeId})`,
    enabled: input.enabled ?? existingMeta?.enabled ?? true,
    publicFields: { ...(existingMeta?.publicFields ?? {}), ...publicFields },
    updatedAt: new Date().toISOString(),
  };

  writeJsonAtomic(metaPath, nextMeta, 0o644);
  writeJsonAtomic(credPath, nextCreds, 0o600);
  fs.mkdirSync(path.join(aDir, "groups"), { recursive: true });
  fs.mkdirSync(path.join(aDir, "members"), { recursive: true });

  const found = listChannelAccounts(sandboxRoot).find(
    (v) => v.platform === input.platform && v.accountId === safeId,
  );
  if (!found) throw new Error("Không thể đọc lại tài khoản vừa lưu.");
  return found;
}

export function toggleChannelAccount(
  platform: ChannelPlatform,
  accountId: string,
  enabled: boolean,
  sandboxRoot?: string,
): void {
  const aDir = accountDir(platform, accountId, sandboxRoot);
  const metaPath = path.join(aDir, "channel.json");
  const existing = readJsonSafe<ChannelAccountMeta>(metaPath);
  if (!existing) throw new Error("Chỉ hỗ trợ bật/tắt trực tiếp các tài khoản cô lập (channels/).");
  existing.enabled = enabled;
  existing.updatedAt = new Date().toISOString();
  writeJsonAtomic(metaPath, existing, 0o644);
}

export function deleteChannelAccount(
  platform: ChannelPlatform,
  accountId: string,
  sandboxRoot?: string,
): void {
  const aDir = accountDir(platform, accountId, sandboxRoot);
  if (!fs.existsSync(aDir)) {
    throw new Error("Không tìm thấy tài khoản cô lập cần xóa.");
  }
  fs.rmSync(aDir, { recursive: true, force: true });
}

export async function testChannelAccount(
  input: {
    platform: ChannelPlatform;
    accountId?: string | undefined;
    mode?: "isolated" | "legacy" | undefined;
    secrets?: Record<string, string> | undefined;
  },
  sandboxRoot?: string,
): Promise<{ ok: boolean; detail: string }> {
  if (input.platform === "telegram") {
    const isLegacyMtproto = input.mode === "legacy" && Boolean(input.accountId) && input.accountId !== "bot-default";
    if (isLegacyMtproto) {
      const tgView = buildTelegramSettingsView(sandboxRoot);
      const ok = Boolean(tgView.telegramApiId && tgView.hasApiHash && tgView.hasSessionString);
      return ok
        ? {
            ok: true,
            detail: `MTProto Observer đầy đủ (API_ID ${tgView.telegramApiId}, API_HASH & SESSION_STRING đã lưu, trạng thái: ${tgView.mtprotoEnabled ? "Đang bật" : "Đang tắt"}).`,
          }
        : {
            ok: false,
            detail: "Thiếu TELEGRAM_API_ID, TELEGRAM_API_HASH hoặc TELEGRAM_SESSION_STRING cho MTProto Observer.",
          };
    }
    let token = input.secrets?.botToken?.trim();
    if (!token && input.accountId && input.mode !== "legacy") {
      const creds = readJsonSafe<Record<string, string>>(
        path.join(accountDir("telegram", input.accountId, sandboxRoot), "credentials.json"),
      );
      token = creds?.botToken;
    }
    const res = await testTelegramBotToken(token, sandboxRoot);
    return res.ok
      ? { ok: true, detail: `Telegram Bot hợp lệ: @${res.username} (${res.firstName}, ID ${res.botId})` }
      : { ok: false, detail: res.error || "Bot Token không hợp lệ." };
  }

  const required = SECRET_KEYS_BY_PLATFORM[input.platform][0];
  let stored = "";
  if (input.accountId && required) {
    const creds = readJsonSafe<Record<string, string>>(
      path.join(accountDir(input.platform, input.accountId, sandboxRoot), "credentials.json"),
    );
    stored = creds?.[required] ?? "";
  }
  const hasVal = Boolean((required && input.secrets?.[required]?.trim()) || stored);
  return hasVal
    ? { ok: true, detail: `Đã xác nhận cấu hình ${input.platform.toUpperCase()} đầy đủ (sẵn sàng cắm Adapter).` }
    : { ok: false, detail: `Thiếu khóa bắt buộc "${required}" cho ${input.platform.toUpperCase()}.` };
}
