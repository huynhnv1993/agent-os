import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgyBridgeClient } from "../src/ai/agy-bridge-client.js";
import { CliModelProvider } from "../src/ai/cli-provider.js";
import { ImageGeneratorService } from "../src/ai/image-generator.js";
import { loadConfig } from "../src/config/env.js";
import { startAgyHostBridgeServer } from "../src/scripts/agy-host-bridge.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { GroupSyncService } from "../src/storage/group-sync-service.js";
import type { HistoricalGroupMediaItem, HistoricalGroupTextMessage } from "../src/telegram/mtproto-observer.js";

const tempDirs: string[] = [];
const serverClosers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (serverClosers.length > 0) {
    await serverClosers.pop()?.().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  vi.restoreAllMocks();
});

describe("v17.0 Docker Multi-Provider Transport, Paginated /sync & /mediadl", () => {
  it("loads PA1 (openai-compatible), PA2 (agy-bridge), and PA3 (gemini) configs cleanly", () => {
    const pa1 = loadConfig({
      TELEGRAM_BOT_TOKEN: "123456789:TEST_TOKEN",
      AI_CLI_PROVIDER: "openai-compatible",
      OPENAI_BASE_URL: "https://api.openai.com/v1",
      OPENAI_API_KEY: "sk-test-key",
      OPENAI_CHAT_MODEL: "gpt-4o-mini",
      IMAGE_GEN_PROVIDER: "pollinations",
    });
    expect(pa1.aiCliProvider).toBe("openai-compatible");

    expect(() =>
      loadConfig({
        TELEGRAM_BOT_TOKEN: "123456789:TEST_TOKEN",
        AI_CLI_PROVIDER: "openai-compatible",
      }),
    ).toThrow(/OPENAI_API_KEY/);

    const pa2 = loadConfig({
      TELEGRAM_BOT_TOKEN: "123456789:TEST_TOKEN",
      AI_CLI_PROVIDER: "agy-bridge",
      AGY_BRIDGE_URL: "http://host.docker.internal:18923/",
      AGY_BRIDGE_TOKEN: "secret123",
      IMAGE_GEN_PROVIDER: "agy-bridge",
    });
    expect(pa2.aiCliProvider).toBe("agy-bridge");
    expect(pa2.agyBridgeUrl).toBe("http://host.docker.internal:18923");
    expect(pa2.imageGenProvider).toBe("agy-bridge");

    const pa3 = loadConfig({
      TELEGRAM_BOT_TOKEN: "123456789:TEST_TOKEN",
      AI_CLI_PROVIDER: "gemini",
      AI_CLI_MODEL: "gemini-2.5-flash",
      IMAGE_GEN_PROVIDER: "pollinations",
    });
    expect(pa3.aiCliProvider).toBe("gemini");
  });

  it("executes PA1 (openai-compatible) primary generation via OpenAI-compatible HTTP endpoint", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "PA1 OpenAI-Compatible OK" } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const provider = new CliModelProvider({
      provider: "openai-compatible",
      model: "gpt-4o-mini",
      timeoutMs: 10_000,
      workingDir: os.tmpdir(),
      primaryChat: {
        baseUrl: "https://mock-openai.local/v1",
        apiKey: "sk-mock",
        model: "gpt-4o-mini",
      },
    });

    const res = await provider.generate("xin chao");
    expect(res.provider).toBe("openai-compatible");
    expect(res.text).toBe("PA1 OpenAI-Compatible OK");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("bridges text + image generation/editing end-to-end with Bearer auth (PA2 AGY Host Bridge)", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-bridge-"));
    tempDirs.push(dir);
    const hostSandbox = new SandboxFs(path.join(dir, "host"), 512_000);
    const dockerSandbox = new SandboxFs(path.join(dir, "docker"), 512_000);
    await hostSandbox.ensureRoot();
    await dockerSandbox.ensureRoot();

    // Seed fake generated PNG inside hostSandbox
    await hostSandbox.writeBinaryFile("generated/host-out.png", Buffer.from("PNG_MOCK_BYTES"), 1024 * 1024);

    const server = await startAgyHostBridgeServer({
      port: 0,
      host: "127.0.0.1",
      token: "bridge-secret-token",
      sandboxRoot: hostSandbox.rootDir,
      agyProvider: {
        generate: async (prompt, sessionKey) => ({
          text: `Bridge reply for [${sessionKey ?? "none"}]: ${prompt.slice(0, 30)}`,
          conversationId: "conv-1",
          durationMs: 12,
        }),
        resetSession: async () => undefined,
        getActiveWorkerCount: () => 1,
        close: () => undefined,
      },
      imageGenerator: {
        generateAndSave: async () => ({
          relativePath: "generated/host-out.png",
          bytes: 14,
          mimeType: "image/png",
          provider: "agy",
          durationMs: 15,
          finalPrompt: "test",
        }),
        editAndSave: async (opts) => {
          expect(fs.existsSync(path.join(hostSandbox.rootDir, opts.sourceRelativePath))).toBe(true);
          return {
            relativePath: "generated/host-out.png",
            bytes: 14,
            mimeType: "image/png",
            provider: "agy",
            durationMs: 18,
            finalPrompt: opts.prompt,
          };
        },
      },
    });
    serverClosers.push(server.close);

    // Rejects unauthorized requests with 401
    const unauth = await fetch(`${server.url}/health`);
    expect(unauth.status).toBe(401);

    // Authorized PA2 CliModelProvider + ImageGeneratorService
    const cli = new CliModelProvider({
      provider: "agy-bridge",
      timeoutMs: 10_000,
      workingDir: dockerSandbox.rootDir,
      agyBridge: { baseUrl: server.url, token: "bridge-secret-token" },
    });
    const textRes = await cli.generate("chao tu docker", { sessionKey: "chat:-1001" });
    expect(textRes.provider).toBe("agy-bridge");
    expect(textRes.text).toContain("chao tu docker");

    const imgGen = new ImageGeneratorService(dockerSandbox, {
      provider: "agy-bridge",
      agyBridgeClient: new AgyBridgeClient({ baseUrl: server.url, token: "bridge-secret-token" }),
    });
    const genImg = await imgGen.generateAndSave({ prompt: "ly cà phê sữa đá", style: "raw" });
    expect(genImg.provider).toBe("agy-bridge");
    expect(fs.existsSync(path.join(dockerSandbox.rootDir, genImg.relativePath))).toBe(true);

    await dockerSandbox.writeBinaryFile("uploads/src.jpg", Buffer.from("MOCK_JPEG_SOURCE_IMAGE_BYTES_12345"), 1024 * 1024);
    const editedImg = await imgGen.editAndSave({
      sourceRelativePath: "uploads/src.jpg",
      prompt: "đổi nền biển",
    });
    expect(editedImg.provider).toBe("agy-bridge");
    expect(fs.existsSync(path.join(dockerSandbox.rootDir, editedImg.relativePath))).toBe(true);
  });

  it("supports paginated full-history /sync all + resume checkpoints with zero transcript duplicates", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-sync-"));
    tempDirs.push(dir);
    const sandbox = new SandboxFs(dir, 512_000);
    await sandbox.ensureRoot();
    const memoryDb = new GroupMemoryDb(sandbox);

    try {
      const chatId = -1009911;
      const page1Msgs: HistoricalGroupTextMessage[] = [
        {
          messageId: 102,
          senderUserId: 11,
          senderName: "@huynhnv135",
          isBot: false,
          text: "Chiều nay triển khai Docker nhé anh em",
          createdAt: "2026-12-10T08:00:00.000Z",
        },
        {
          messageId: 101,
          senderUserId: 12,
          senderName: "@vuta19",
          isBot: false,
          text: "Ok chốt phương án deploy nhé",
          createdAt: "2026-12-10T07:55:00.000Z",
        },
      ];
      const page2Msgs: HistoricalGroupTextMessage[] = [
        {
          messageId: 99,
          senderUserId: 11,
          senderName: "@huynhnv135",
          isBot: false,
          text: "Tin nhắn lịch sử rất cũ tuần trước",
          createdAt: "2026-12-01T09:10:00.000Z",
        },
      ];

      const mockMtproto = {
        isRunning: true,
        fetchGroupHistoryPaginated: vi.fn(async (_cid: number, opts?: { offsetId?: number }) => {
          if (!opts?.offsetId) {
            return {
              messages: [...page1Msgs].reverse(),
              pagesFetched: 1,
              rawScanned: 2,
              nextOffsetId: 101,
              hasMore: true,
              reachedCutoff: false,
            };
          }
          return {
            messages: page2Msgs,
            pagesFetched: 1,
            rawScanned: 1,
            nextOffsetId: 99,
            hasMore: false,
            reachedCutoff: false,
          };
        }),
        fetchGroupMediaPaginated: vi.fn(),
        downloadGroupMessageMedia: vi.fn(),
      };

      const syncSvc = new GroupSyncService({
        sandbox,
        memoryDb,
        getMtproto: () => mockMtproto,
      });

      const r1 = await syncSvc.syncGroupHistory(chatId, { mode: "all", limit: 2 });
      expect(r1.transcriptSaved).toBe(2);
      expect(r1.hasMore).toBe(true);
      expect(r1.oldestSyncedMsgId).toBe(101);

      const r2 = await syncSvc.syncGroupHistory(chatId, { mode: "resume", limit: 10 });
      expect(r2.transcriptSaved).toBe(1);
      expect(r2.hasMore).toBe(false);

      // Re-running `/sync all` must produce 0 duplicate transcript writes!
      const rDup = await syncSvc.syncGroupHistory(chatId, { mode: "all", limit: 10 });
      expect(rDup.transcriptSaved).toBe(0);

      const state = await syncSvc.getSyncState(chatId);
      expect(state.completedAll).toBe(false); // This fresh all-scan stopped at a partial page.
      expect(state.coverage?.status).toBe("partial");
      expect(state.totalTranscriptSaved).toBe(3);

      const txDec10 = await sandbox.readTextFile(".bot/groups/m1009911/transcript-2026-12-10.jsonl");
      expect(txDec10.trim().split("\n")).toHaveLength(2);
    } finally {
      memoryDb.closeAll();
    }
  });

  it("downloads batch & single group media safely into workspace/downloads/ with dedup & path sanitization", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-mdl-"));
    tempDirs.push(dir);
    const sandbox = new SandboxFs(dir, 512_000);
    await sandbox.ensureRoot();
    const memoryDb = new GroupMemoryDb(sandbox);

    try {
      const chatId = -1009922;
      const items: HistoricalGroupMediaItem[] = [
        {
          messageId: 501,
          senderUserId: 11,
          senderName: "@huynhnv135",
          mediaKind: "photo",
          fileName: "../../evil/../beach_photo.jpg",
          caption: "ảnh nhóm",
          createdAt: "2026-12-10T10:00:00.000Z",
          download: async () => Buffer.from("JPEG_BINARY_OK"),
        },
        {
          messageId: 502,
          senderUserId: 12,
          senderName: "@vuta19",
          mediaKind: "document",
          fileName: "spec_v17.pdf",
          sizeBytes: 999 * 1024 * 1024, // Exceeds maxMediaFileMb=10 -> skipped!
          caption: "",
          createdAt: "2026-12-10T11:00:00.000Z",
          download: async () => Buffer.from("SHOULD_NOT_DOWNLOAD"),
        },
      ];

      const mockMtproto = {
        isRunning: true,
        fetchGroupHistoryPaginated: vi.fn(),
        fetchGroupMediaPaginated: vi.fn(async () => ({
          items,
          pagesFetched: 1,
          rawScanned: 2,
          nextOffsetId: 501,
          hasMore: false,
        })),
        downloadGroupMessageMedia: vi.fn(),
      };

      const syncSvc = new GroupSyncService({
        sandbox,
        memoryDb,
        getMtproto: () => mockMtproto,
        maxMediaFileMb: 10,
      });

      const res1 = await syncSvc.downloadGroupMediaBatch(chatId, { mediaFilter: "all", limit: 20 });
      expect(res1.downloaded).toBe(1);
      expect(res1.skippedTooLarge).toBe(1);
      expect(res1.savedPaths[0]).toMatch(/^downloads\/m1009922\/photo\/2026-12\/2026-12-10_msg501_/);
      expect(fs.existsSync(path.join(sandbox.rootDir, res1.savedPaths[0]!))).toBe(true);

      // Re-run batch -> skips msg 501 as duplicate!
      const res2 = await syncSvc.downloadGroupMediaBatch(chatId, { mediaFilter: "all", limit: 20 });
      expect(res2.downloaded).toBe(0);
      expect(res2.skippedDuplicate).toBe(1);
    } finally {
      memoryDb.closeAll();
    }
  });
});
