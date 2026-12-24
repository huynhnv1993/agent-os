import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SandboxError, SandboxFs } from "../src/security/sandbox-fs.js";

describe("SandboxFs", () => {
  let tmpDir: string;
  let sandbox: SandboxFs;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-sandbox-"));
    sandbox = new SandboxFs(tmpDir, 4096);
    await sandbox.ensureRoot();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("writes, reads, and lists files inside sandbox", async () => {
    const savedPath = await sandbox.writeTextFile("notes/hello.md", "Xin chào Cục Súc");
    expect(savedPath).toBe("notes/hello.md");

    const content = await sandbox.readTextFile("notes/hello.md");
    expect(content).toBe("Xin chào Cục Súc");

    const rootEntries = await sandbox.listDir(".");
    expect(rootEntries).toEqual([
      { name: "notes", relativePath: "notes", type: "dir", size: 0 },
    ]);
  });

  it("blocks parent directory traversal escapes", async () => {
    await expect(sandbox.resolveSafePath("../secret.txt")).rejects.toThrow(SandboxError);
    await expect(sandbox.resolveSafePath("sub/../../secret.txt")).rejects.toThrow(SandboxError);
  });

  it("blocks absolute paths, Windows drives, and null bytes", async () => {
    await expect(sandbox.resolveSafePath("C:\\Windows\\win.ini")).rejects.toThrow(SandboxError);
    await expect(sandbox.resolveSafePath("\\\\server\\share\\a.txt")).rejects.toThrow(SandboxError);
    await expect(sandbox.resolveSafePath("notes\0.txt")).rejects.toThrow(SandboxError);
  });

  it("enforces max text file byte limits", async () => {
    const oversized = "a".repeat(5000);
    await expect(sandbox.writeTextFile("big.txt", oversized)).rejects.toThrow(SandboxError);
  });

  it("validates local sandbox images before publishing", async () => {
    await sandbox.writeBinaryFile("images/banner.png", Buffer.from([137, 80, 78, 71, 13, 10]));
    await sandbox.writeTextFile("images/not-image.txt", "plain");

    const valid = await sandbox.resolveReadableImage("images/banner.png");
    expect(valid.relativePath).toBe("images/banner.png");
    expect(valid.size).toBe(6);

    await expect(sandbox.resolveReadableImage("images/not-image.txt")).rejects.toThrow(SandboxError);
    await expect(sandbox.resolveReadableImage("../banner.png")).rejects.toThrow(SandboxError);
  });
});
