import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryObserver, type TextGenerator } from "../src/storage/group-observer.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";

describe("GroupMemoryObserver", () => {
  let tmpDir: string;
  let sandbox: SandboxFs;
  let store: KnowledgeStore;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-obs-"));
    sandbox = new SandboxFs(tmpDir);
    store = new KnowledgeStore(sandbox);
    await store.init();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("records passive transcripts and summarizes into long-term group memory", async () => {
    const ai: TextGenerator = {
      generate: vi.fn(async () => ({
        text: "- Chốt lịch phát hành v2.0 vào thứ 6.\n- Nam phụ trách server staging.",
      })),
    };

    const observer = new GroupMemoryObserver(sandbox, store, ai, {
      enabled: true,
      minMessages: 10,
      intervalMs: 60_000,
      compactMaxChars: 10_000,
    });

    await observer.observe({
      chatId: -10099,
      userId: 10,
      speaker: "@nam",
      kind: "text",
      content: "Thứ 6 phát hành v2.0 nhé anh em",
    });
    await observer.observe({
      chatId: -10099,
      userId: 11,
      speaker: "@lan",
      kind: "document",
      content: "[Đã gửi file: spec.pdf] Tài liệu release",
    });

    expect(observer.getBufferedCount(-10099)).toBe(2);

    const res = await observer.flushGroup(-10099);
    expect(res.summarizedCount).toBe(2);
    expect(res.compacted).toBe(false);
    expect(observer.getBufferedCount(-10099)).toBe(0);

    const longTerm = await store.getGroupLongTermMemory(-10099);
    expect(longTerm).toContain("phát hành v2.0");

    const files = await sandbox.listDir(".bot/groups/m10099", { includeHidden: true });
    expect(files.some((f) => f.name.startsWith("transcript-") && f.name.endsWith(".jsonl"))).toBe(true);
  });

  it("auto-compacts long-term memory and archives previous version when exceeding threshold", async () => {
    const ai: TextGenerator = {
      generate: vi
        .fn()
        .mockResolvedValueOnce({ text: `- ${"Thông tin rất dài ".repeat(30)}` })
        .mockResolvedValueOnce({
          text: "## Tổng hợp tối ưu\n- Thông tin cốt lõi đã nén gọn và giữ đủ dữ liệu quan trọng.",
        }),
    };

    const observer = new GroupMemoryObserver(sandbox, store, ai, {
      enabled: true,
      minMessages: 10,
      intervalMs: 60_000,
      compactMaxChars: 200,
    });

    await observer.observe({
      chatId: -10077,
      userId: 1,
      speaker: "@minh",
      kind: "text",
      content: "Rất nhiều thông tin quan trọng",
    });

    const res = await observer.flushGroup(-10077);
    expect(res.compacted).toBe(true);

    const longTerm = await store.getGroupLongTermMemory(-10077);
    expect(longTerm).toContain("Đã tối ưu");
    expect(longTerm).toContain("Tổng hợp tối ưu");
  });
});
