import "dotenv/config";
import path from "node:path";
import { ProcessWatchdog } from "../security/process-watchdog.js";

async function main(): Promise<void> {
  const sandboxRoot = path.resolve(process.env.SANDBOX_ROOT || "./workspace");
  const watchdog = new ProcessWatchdog({ sandboxRoot });
  const res = await watchdog.runSqliteBackupNow();
  const mb = (res.totalBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `💾 Backup ${res.dateKey} done in ${res.durationMs}ms: ${res.backedUpFiles.length} DB(s) (${mb} MB), pruned ${res.prunedOldDirs} old dir(s) -> ${res.backupDir}`,
  );
  if (res.failedFiles.length > 0) {
    console.error("⚠️ Failed files:", res.failedFiles.join("; "));
    process.exit(1);
  }
}

void main();
