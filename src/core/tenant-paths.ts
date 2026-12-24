import fs from "node:fs";
import path from "node:path";

export const SUPPORTED_PLATFORMS = ["telegram", "zalo", "whatsapp", "discord", "slack", "web"] as const;
export type ChannelPlatform = (typeof SUPPORTED_PLATFORMS)[number];

export interface TenantKey {
  platform: ChannelPlatform;
  accountId: string;
}

export interface TenantPaths {
  tenant: TenantKey;
  isLegacyFallback: boolean;
  rootDir: string;
  sharedDir: string;
  channelConfigPath: string;
  credentialsPath: string;
  rulesPath: string;
  memoryPath: string;
  disabledGroupsPath: string;
  groupsDir: string;
  membersDir: string;
  archiveDir: string;
  groupDir: (chatId: string | number) => string;
  memberDir: (userId: string | number) => string;
}

export function sanitizeSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]/g, "_");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error(`Invalid tenant path segment: "${raw}"`);
  }
  return cleaned;
}

export function formatCompositeMemberId(tenant: TenantKey, userId: string | number): string {
  return `${tenant.platform}:${sanitizeSegment(String(userId))}`;
}

export function formatGroupSlug(chatId: string | number): string {
  return sanitizeSegment(String(chatId).replace("-", "m"));
}

export function getBotRoot(sandboxRoot?: string): string {
  const base = sandboxRoot || process.env.SANDBOX_ROOT || path.join(process.cwd(), "workspace");
  return path.join(base, ".bot");
}

export function getSharedPaths(sandboxRoot?: string): {
  sharedDir: string;
  providerRoutingPath: string;
  knowledgeVaultPath: string;
  domainsDir: string;
} {
  const botRoot = getBotRoot(sandboxRoot);
  const sharedDir = path.join(botRoot, "shared");
  const useLegacyShared = !fs.existsSync(sharedDir);
  return {
    sharedDir: useLegacyShared ? botRoot : sharedDir,
    providerRoutingPath: path.join(useLegacyShared ? botRoot : sharedDir, "provider-routing.json"),
    knowledgeVaultPath: path.join(useLegacyShared ? botRoot : sharedDir, "knowledge_vault.sqlite"),
    domainsDir: path.join(useLegacyShared ? botRoot : sharedDir, "domains"),
  };
}

/**
 * Resolves isolated storage paths for a `(platform, accountId)` tenant.
 * Automatically falls back to legacy `.bot/groups|members|account-archive` paths
 * for Telegram when the new `channels/telegram/<accountId>` directory has not been migrated yet.
 */
export function resolveTenantPaths(
  tenant: TenantKey,
  sandboxRoot?: string,
  options?: { preferLegacy?: boolean },
): TenantPaths {
  const botRoot = getBotRoot(sandboxRoot);
  const accountSeg = sanitizeSegment(tenant.accountId);
  const tenantRoot = path.join(botRoot, "channels", tenant.platform, accountSeg);
  const shared = getSharedPaths(sandboxRoot);

  const shouldUseLegacy =
    tenant.platform === "telegram" &&
    !fs.existsSync(tenantRoot) &&
    (options?.preferLegacy ?? true) &&
    (fs.existsSync(path.join(botRoot, "groups")) || fs.existsSync(path.join(botRoot, "members")));

  if (shouldUseLegacy) {
    const legacyArchive = path.join(botRoot, "account-archive", accountSeg);
    return {
      tenant: { platform: tenant.platform, accountId: accountSeg },
      isLegacyFallback: true,
      rootDir: botRoot,
      sharedDir: shared.sharedDir,
      channelConfigPath: path.join(botRoot, "telegram-settings.json"),
      credentialsPath: path.join(botRoot, "telegram-settings.json"),
      rulesPath: path.join(botRoot, "RULES.md"),
      memoryPath: path.join(botRoot, "MEMORY.md"),
      disabledGroupsPath: path.join(botRoot, "disabled-groups.json"),
      groupsDir: path.join(botRoot, "groups"),
      membersDir: path.join(botRoot, "members"),
      archiveDir: legacyArchive,
      groupDir: (chatId) => path.join(botRoot, "groups", formatGroupSlug(chatId)),
      memberDir: (userId) => path.join(botRoot, "members", sanitizeSegment(String(userId))),
    };
  }

  return {
    tenant: { platform: tenant.platform, accountId: accountSeg },
    isLegacyFallback: false,
    rootDir: tenantRoot,
    sharedDir: shared.sharedDir,
    channelConfigPath: path.join(tenantRoot, "channel.json"),
    credentialsPath: path.join(tenantRoot, "credentials.enc.json"),
    rulesPath: path.join(tenantRoot, "RULES.md"),
    memoryPath: path.join(tenantRoot, "MEMORY.md"),
    disabledGroupsPath: path.join(tenantRoot, "disabled-groups.json"),
    groupsDir: path.join(tenantRoot, "groups"),
    membersDir: path.join(tenantRoot, "members"),
    archiveDir: path.join(tenantRoot, "archive"),
    groupDir: (chatId) => path.join(tenantRoot, "groups", formatGroupSlug(chatId)),
    memberDir: (userId) => path.join(tenantRoot, "members", sanitizeSegment(String(userId))),
  };
}

export interface DiscoveredChannelInfo {
  platform: ChannelPlatform;
  accountId: string;
  mode: "isolated" | "legacy";
  groupCount: number;
  memberCount: number;
}

function countSubdirs(dir: string): number {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).length;
  } catch {
    return 0;
  }
}

export function discoverChannels(sandboxRoot?: string): DiscoveredChannelInfo[] {
  const botRoot = getBotRoot(sandboxRoot);
  const results: DiscoveredChannelInfo[] = [];
  const channelsRoot = path.join(botRoot, "channels");

  if (fs.existsSync(channelsRoot)) {
    for (const platformEntry of fs.readdirSync(channelsRoot, { withFileTypes: true })) {
      if (!platformEntry.isDirectory()) continue;
      if (!(SUPPORTED_PLATFORMS as readonly string[]).includes(platformEntry.name)) continue;
      const platform = platformEntry.name as ChannelPlatform;
      const pDir = path.join(channelsRoot, platform);
      for (const accEntry of fs.readdirSync(pDir, { withFileTypes: true })) {
        if (!accEntry.isDirectory()) continue;
        const accDir = path.join(pDir, accEntry.name);
        results.push({
          platform,
          accountId: accEntry.name,
          mode: "isolated",
          groupCount: countSubdirs(path.join(accDir, "groups")),
          memberCount: countSubdirs(path.join(accDir, "members")),
        });
      }
    }
  }

  // Also report legacy Telegram root if present and not yet mirrored under channels/telegram/
  const hasTelegramIsolated = results.some((r) => r.platform === "telegram");
  if (!hasTelegramIsolated && (fs.existsSync(path.join(botRoot, "groups")) || fs.existsSync(path.join(botRoot, "members")))) {
    let legacyAccountId = "default";
    const archiveRoot = path.join(botRoot, "account-archive");
    if (fs.existsSync(archiveRoot)) {
      const dirs = fs.readdirSync(archiveRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
      if (dirs[0]) legacyAccountId = dirs[0].name;
    }
    results.push({
      platform: "telegram",
      accountId: legacyAccountId,
      mode: "legacy",
      groupCount: countSubdirs(path.join(botRoot, "groups")),
      memberCount: countSubdirs(path.join(botRoot, "members")),
    });
  }

  return results;
}
