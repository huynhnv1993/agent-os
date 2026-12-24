import fs from "node:fs/promises";
import path from "node:path";
import dotenv from "dotenv";
import { startAdminConsole } from "../admin/console-server.js";
import { SandboxFs } from "../security/sandbox-fs.js";

async function main(): Promise<void> {
  const config = dotenv.parse(await fs.readFile(path.resolve(".env.docker"), "utf8"));
  // The host console reads the bind-mounted workspace, not the container's /app path.
  const sandbox = new SandboxFs(path.resolve(process.env.ADMIN_WORKSPACE || "workspace"));
  await sandbox.ensureRoot();
  const running = await startAdminConsole(sandbox, config);
  console.log(`Admin console ready: ${running.url} (launch link is stored privately; no credentials logged)`);
  const stop = running.close;
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
}
void main().catch(error => {
  console.error((error as NodeJS.ErrnoException).code === "EADDRINUSE"
    ? "Admin port is already in use. Keep the existing console or stop it before restarting; no alternate port was opened."
    : "Admin console failed to start; check fixed port, configuration and workspace access.");
  process.exitCode = 1;
});
