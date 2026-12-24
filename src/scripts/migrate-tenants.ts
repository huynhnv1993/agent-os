import fs from "node:fs";
import path from "node:path";
import { getBotRoot, resolveTenantPaths } from "../core/tenant-paths.js";

export interface MigrationPlanItem {
  from: string;
  to: string;
  kind: "dir" | "file";
  exists: boolean;
}

export function buildTenantMigrationPlan(
  accountId: string,
  sandboxRoot?: string,
): { targetRoot: string; backupDir: string; items: MigrationPlanItem[] } {
  const botRoot = getBotRoot(sandboxRoot);
  const target = resolveTenantPaths(
    { platform: "telegram", accountId },
    sandboxRoot,
    { preferLegacy: false },
  );
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(botRoot, "backups", `pre-tenant-migration-${stamp}`);

  const candidates: Array<{ from: string; to: string; kind: "dir" | "file" }> = [
    { from: path.join(botRoot, "groups"), to: target.groupsDir, kind: "dir" },
    { from: path.join(botRoot, "members"), to: target.membersDir, kind: "dir" },
    { from: path.join(botRoot, "account-archive", accountId), to: target.archiveDir, kind: "dir" },
    { from: path.join(botRoot, "RULES.md"), to: target.rulesPath, kind: "file" },
    { from: path.join(botRoot, "MEMORY.md"), to: target.memoryPath, kind: "file" },
    { from: path.join(botRoot, "disabled-groups.json"), to: target.disabledGroupsPath, kind: "file" },
    { from: path.join(botRoot, "telegram-settings.json"), to: target.channelConfigPath, kind: "file" },
  ];

  const items: MigrationPlanItem[] = candidates.map((c) => ({
    ...c,
    exists: fs.existsSync(c.from),
  }));

  return { targetRoot: target.rootDir, backupDir, items };
}

function copyEntryRecursive(src: string, dst: string): void {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyEntryRecursive(path.join(src, entry), path.join(dst, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const accountArg = args.find((a) => a.startsWith("--account="))?.split("=")[1]?.trim();

  const botRoot = getBotRoot();
  let accountId = accountArg || "";
  if (!accountId) {
    const archiveRoot = path.join(botRoot, "account-archive");
    if (fs.existsSync(archiveRoot)) {
      const dirs = fs.readdirSync(archiveRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
      if (dirs[0]) accountId = dirs[0].name;
    }
  }
  if (!accountId) accountId = "default";

  const plan = buildTenantMigrationPlan(accountId);
  console.log(`=== Tenant Migration Plan (platform=telegram, accountId=${accountId}) ===`);
  console.log(`Mode  : ${apply ? "APPLY (copy with backup)" : "DRY-RUN (read-only preview)"}`);
  console.log(`Target: ${plan.targetRoot}`);
  if (apply) console.log(`Backup: ${plan.backupDir}`);

  const existing = plan.items.filter((i) => i.exists);
  for (const item of existing) {
    console.log(`  - [${item.kind}] ${item.from} -> ${item.to}`);
  }
  if (existing.length === 0) {
    console.log("  (Không tìm thấy dữ liệu legacy để migrate.)");
    return;
  }

  if (!apply) {
    console.log("\nChạy kèm cờ --apply (sau khi dừng bot) để sao lưu và copy sang cấu trúc channels/.");
    return;
  }

  fs.mkdirSync(plan.backupDir, { recursive: true });
  for (const item of existing) {
    const backupTarget = path.join(plan.backupDir, path.basename(item.from));
    copyEntryRecursive(item.from, backupTarget);
    copyEntryRecursive(item.from, item.to);
  }
  console.log(`\n✅ Đã sao lưu & copy ${existing.length} mục sang ${plan.targetRoot}. (Dữ liệu legacy vẫn được giữ nguyên làm bản dự phòng.)`);
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`) {
  main();
}
