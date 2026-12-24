import { z } from "zod";

const schema = z.object({
  ACCOUNT_ARCHIVE_ENABLED: z.enum(["true", "false"]).default("false"),
  ACCOUNT_ARCHIVE_INTERVAL_SECONDS: z.coerce.number().int().min(15).max(3600).default(60),
  ACCOUNT_ARCHIVE_CYCLE_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
  ACCOUNT_ARCHIVE_PAGE_SIZE: z.coerce.number().int().min(1).max(100).default(100),
  ACCOUNT_ARCHIVE_PAGES_PER_GROUP: z.coerce.number().int().min(2).max(20).default(2),
  ACCOUNT_ARCHIVE_GROUPS_PER_CYCLE: z.coerce.number().int().min(1).max(100).default(10),
  ACCOUNT_ARCHIVE_MAX_FILE_MB: z.coerce.number().int().min(1).max(4096).default(500),
  ACCOUNT_ARCHIVE_MEDIA_MB_PER_CYCLE: z.coerce.number().int().min(1).max(16384).default(512),
  ACCOUNT_ARCHIVE_MEDIA_FILES_PER_CYCLE: z.coerce.number().int().min(1).max(1000).default(20),
  ACCOUNT_ARCHIVE_MIN_FREE_MB: z.coerce.number().int().min(64).max(1048576).default(1024),
});
export interface AccountArchiveConfig {
  enabled: boolean;
  intervalMs: number;
  cycleMs: number;
  pageSize: number;
  pagesPerGroup: number;
  groupsPerCycle: number;
  maxFileBytes: number;
  mediaBytesPerCycle: number;
  mediaFilesPerCycle: number;
  minFreeBytes: number;
}
export function loadAccountArchiveConfig(env: NodeJS.ProcessEnv = process.env): AccountArchiveConfig {
  const s = schema.parse(env);
  if (s.ACCOUNT_ARCHIVE_MEDIA_MB_PER_CYCLE < s.ACCOUNT_ARCHIVE_MAX_FILE_MB) {
    throw new Error("ACCOUNT_ARCHIVE_MEDIA_MB_PER_CYCLE must be >= ACCOUNT_ARCHIVE_MAX_FILE_MB");
  }
  return {
    enabled: s.ACCOUNT_ARCHIVE_ENABLED === "true", intervalMs: s.ACCOUNT_ARCHIVE_INTERVAL_SECONDS * 1000,
    cycleMs: s.ACCOUNT_ARCHIVE_CYCLE_SECONDS * 1000,
    pageSize: s.ACCOUNT_ARCHIVE_PAGE_SIZE, pagesPerGroup: s.ACCOUNT_ARCHIVE_PAGES_PER_GROUP,
    groupsPerCycle: s.ACCOUNT_ARCHIVE_GROUPS_PER_CYCLE,
    maxFileBytes: s.ACCOUNT_ARCHIVE_MAX_FILE_MB * 1048576,
    mediaBytesPerCycle: s.ACCOUNT_ARCHIVE_MEDIA_MB_PER_CYCLE * 1048576,
    mediaFilesPerCycle: s.ACCOUNT_ARCHIVE_MEDIA_FILES_PER_CYCLE,
    minFreeBytes: s.ACCOUNT_ARCHIVE_MIN_FREE_MB * 1048576,
  };
}
