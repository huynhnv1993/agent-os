import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { SandboxFs } from "../security/sandbox-fs.js";

const directory = ".bot/model-settings";
const keyFile = `${directory}/key`;
const recordFile = `${directory}/settings.enc`;
const aad = Buffer.from("owner-model-settings:v1");

async function privatePath(sandbox: SandboxFs, name: string, access: "read" | "replace" = "read"): Promise<string> {
  const target = await sandbox.resolveSafePath(name);
  const parent = path.dirname(target);
  if (await fs.realpath(parent) !== parent) throw new Error("Invalid model settings path");
  try {
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.nlink !== 1 || (access === "read" && stat.size > 32768)) {
      throw new Error("Invalid model settings record");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return target;
}

/** Private workspace metadata, never returned by the console or user file tools.
 * Keep the whole workspace private. The separate key protects a copied record,
 * not an attacker who can read both files as the bot account.
 */
export class ModelSettingsStore {
  constructor(private readonly sandbox: SandboxFs) {}

  async read(): Promise<unknown> {
    let data: Buffer;
    try { data = await fs.readFile(await privatePath(this.sandbox, recordFile)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const key = await fs.readFile(await privatePath(this.sandbox, keyFile));
    if (data.length <= 28) throw new Error("Incomplete model settings record");
    const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    decipher.setAAD(aad);
    decipher.setAuthTag(data.subarray(12, 28));
    const clear = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
    return JSON.parse(clear.toString("utf8")) as unknown;
  }

  async reset(): Promise<void> {
    // Removing the record commits the reset. Never read oversized or damaged files to discard them.
    try { await fs.unlink(await privatePath(this.sandbox, recordFile, "replace")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    // An orphaned key must not keep a successfully reset runtime on the previous route.
    try { await fs.unlink(await privatePath(this.sandbox, keyFile, "replace")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[ModelSettings] Unable to remove orphaned key.");
    }
  }

  async save(settings: unknown): Promise<void> {
    await this.sandbox.makeDir(directory);
    const target = await privatePath(this.sandbox, recordFile, "replace");
    const keyPath = await privatePath(this.sandbox, keyFile);
    let key: Buffer;
    try { key = await fs.readFile(keyPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      key = randomBytes(32);
      await fs.writeFile(keyPath, key, { mode: 0o600, flag: "wx" });
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(settings)), cipher.final()]);
    const temp = await privatePath(this.sandbox, `${directory}/${randomUUID()}.tmp`);
    await fs.writeFile(temp, Buffer.concat([iv, cipher.getAuthTag(), encrypted]), { mode: 0o600, flag: "wx" });
    try { await fs.rename(temp, target); }
    finally { await fs.rm(temp, { force: true }).catch(() => undefined); }
  }
}
