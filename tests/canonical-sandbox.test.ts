import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import type { ActionExecutionContext } from "../src/telegram/actions/types.js";
import type { AiAction } from "../src/ai/action-schema.js";

describe("Canonical internal sandbox containment", () => {
  let temp: string;
  let sandbox: SandboxFs;
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-canonical-"));
    sandbox = new SandboxFs(path.join(temp, "root"));
    await sandbox.ensureRoot();
    await sandbox.writeTextFile(".bot/sample.txt", "internal fixture");
    await sandbox.writeBinaryFile(".bot/sample.png", Buffer.from("fixture"));
    await sandbox.writeBinaryFile(".bot/sample.mp4", Buffer.from("fixture"));
    await sandbox.writeTextFile("public/sample.txt", "public fixture");
    await fs.symlink(path.join(sandbox.rootDir, ".bot"), path.join(sandbox.rootDir, "metadata-alias"), "junction");
  });
  afterEach(async () => {
    if (path.dirname(path.resolve(temp)) !== path.resolve(os.tmpdir()) || !path.basename(temp).startsWith("cucsuc-canonical-")) {
      throw new Error("Unexpected fixture cleanup path");
    }
    await fs.rm(temp, { recursive: true, force: true });
  });

  it("blocks canonical aliases and future descendants while preserving public siblings", async () => {
    for (const target of [".bot", ".bot/sample.txt", "metadata-alias", "metadata-alias/new/sub/file.txt"]) {
      expect(await sandbox.isInternalPath(target)).toBe(true);
      await expect(sandbox.assertNotInternalPath(target)).rejects.toMatchObject({ code: "INTERNAL_PATH_BLOCKED" });
    }
    await sandbox.writeTextFile(".bot-backup/sample.txt", "public sibling");
    await sandbox.writeTextFile("..notes/sample.txt", "valid name");
    for (const target of ["public/sample.txt", ".bot-backup/sample.txt", "..notes/sample.txt"]) {
      expect(await sandbox.isInternalPath(target)).toBe(false);
      await expect(sandbox.assertNotInternalPath(target)).resolves.toBeUndefined();
    }
    expect(await sandbox.listDir(".", { includeHidden: true, excludeInternal: true }))
      .toEqual(expect.arrayContaining([expect.objectContaining({ name: "public" })]));
    const publicNames = (await sandbox.listDir(".", { includeHidden: true, excludeInternal: true })).map(item => item.name);
    expect(publicNames.filter(name => name === ".bot" || name === "metadata-alias")).toEqual([]);
    await expect(sandbox.listDir("metadata-alias", { excludeInternal: true })).rejects.toMatchObject({ code: "INTERNAL_PATH_BLOCKED" });
    expect(await sandbox.readTextFile(".bot/sample.txt")).toBe("internal fixture");
  });

  it.runIf(process.platform === "win32")("uses Windows case semantics for existing and new paths", async () => {
    for (const target of [".BOT/SAMPLE.TXT", ".BoT/new/file.txt", "METADATA-ALIAS/new/file.txt"]) {
      await expect(sandbox.assertNotInternalPath(target)).rejects.toMatchObject({ code: "INTERNAL_PATH_BLOCKED" });
    }
    await expect(sandbox.resolveReadableFile(".BOT/SAMPLE.TXT")).rejects.toMatchObject({ code: "INTERNAL_PATH_BLOCKED" });
  });

  it("uses the canonical internal root when .bot is itself a junction", async () => {
    const separate = new SandboxFs(path.join(temp, "separate"));
    await separate.ensureRoot();
    await separate.writeTextFile("metadata/sample.txt", "internal fixture");
    await fs.symlink(path.join(separate.rootDir, "metadata"), path.join(separate.rootDir, ".bot"), "junction");
    await expect(separate.assertNotInternalPath("metadata/new/file.txt")).rejects.toMatchObject({ code: "INTERNAL_PATH_BLOCKED" });
    expect(await separate.listDir(".", { excludeInternal: true })).toEqual([]);
  });

  it("retains external containment and absolute-path guards", async () => {
    const outside = path.join(temp, "outside");
    await fs.mkdir(outside);
    await fs.symlink(outside, path.join(sandbox.rootDir, "outside-alias"), "junction");
    await expect(sandbox.resolveSafePath("outside-alias/new.txt")).rejects.toMatchObject({ code: "SYMLINK_ESCAPE" });
    await expect(sandbox.resolveSafePath(path.join(sandbox.rootDir, ".bot/sample.txt"))).rejects.toMatchObject({ code: "OUTSIDE_SANDBOX" });
    await expect(sandbox.resolveSafePath("../outside/file.txt")).rejects.toMatchObject({ code: "OUTSIDE_SANDBOX" });
    expect((await sandbox.listDir(".", { excludeInternal: true })).map(item => item.name)).toEqual(["public"]);
  });

  it("applies the same containment to photo, video and file publication", async () => {
    await expect(sandbox.resolveReadableImage("metadata-alias/sample.png")).rejects.toMatchObject({ code: "INTERNAL_PATH_BLOCKED" });
    await expect(sandbox.resolveReadableVideo("metadata-alias/sample.mp4")).rejects.toMatchObject({ code: "INTERNAL_PATH_BLOCKED" });
    await expect(sandbox.resolveReadableFile("metadata-alias/sample.txt")).rejects.toMatchObject({ code: "INTERNAL_PATH_BLOCKED" });
    expect(await sandbox.resolveReadableFile("public/sample.txt")).toMatchObject({ relativePath: "public/sample.txt", size: 14 });
    expect(await sandbox.resolveReadableFile(".bot/sample.txt", undefined, { allowInternalDotBot: true })).toMatchObject({ size: 16 });
  });

  it("enforces containment through executor reads, writes and listing without mutating internal files", async () => {
    const audit = { log: vi.fn(async () => {}) };
    const executor = new ActionExecutor(sandbox, {} as any, {} as any, audit as any);
    const ctx = { chatId: -100, userId: 42, role: "admin", isGroupChat: true, displayName: "Fixture" } as ActionExecutionContext;
    const actions: AiAction[] = [
      { type: "read_file", path: "metadata-alias/sample.txt" },
      { type: "write_file", path: "metadata-alias/new/file.txt", content: "unexpected" },
      { type: "list_dir", path: "metadata-alias" },
    ];
    const result = await executor.executeAll(actions, ctx);
    expect(result.results).toEqual(actions.map(action => ({ tool: action.type, status: "failed" })));
    expect(await sandbox.exists(".bot/new/file.txt")).toBe(false);
    expect(await sandbox.readTextFile(".bot/sample.txt")).toBe("internal fixture");
    const valid = await executor.executeAll([{ type: "write_file", path: "public/new.txt", content: "allowed" }, { type: "list_dir", path: "." }], ctx);
    expect(await sandbox.readTextFile("public/new.txt")).toBe("allowed");
    expect(valid.observations.find(item => item.tool === "list_dir")?.output).not.toContain("metadata-alias");
  });
});
