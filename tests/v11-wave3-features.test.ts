import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Bot, Context } from "grammy";
import { afterEach, describe, expect, it } from "vitest";
import { l2Normalize } from "../src/ai/local-face-id.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GlobalFaceStore } from "../src/storage/face-store.js";
import { GlobalPersonaStore } from "../src/storage/global-persona-store.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { detectImplicitCorrectionCue } from "../src/storage/lesson-queue.js";
import { MediaMemoryStore } from "../src/storage/media-memory.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { registerFaceCommands } from "../src/telegram/face-commands.js";
import { FaceConsentManager } from "../src/telegram/face-consent.js";

const tempDirs: string[] = [];

async function makeTempSandbox(): Promise<SandboxFs> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-v11-w3-"));
  tempDirs.push(dir);
  return new SandboxFs(dir);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("Wave 3: Cross-Group Persona, Implicit Feedback & /face backfill", () => {
  it("GlobalPersonaStore shares ONLY safe style & general interests, strictly blocking group-specific facts & partner names", async () => {
    const sandbox = await makeTempSandbox();
    const personaStore = new GlobalPersonaStore(sandbox);

    const saved = await personaStore.mergeFromGroupProfile({
      userId: 7918,
      displayName: "Vu Tran",
      communicationStyle: {
        tone: "hài hước, thẳng thắn",
        preferredLength: "ngắn gọn",
        addressing: "anh - em",
        habits: ["hay hỏi về công nghệ"],
      },
      interests: [
        "Lập trình Python",
        "AI & Chatbot",
        "Dự án SDK Daifuku bí mật", // MUST BE FILTERED OUT!
        "Chuyện của @nhatnl ngày 2026-12-10", // MUST BE FILTERED OUT!
      ],
      behavioralProfile: {
        personalityTraits: ["hòa đồng"],
        desiresAndGoals: ["xử lý xong Daifuku"],
        strengths: ["chịu trách nhiệm"],
        watchouts: ["dễ overload"],
      },
      temporalFacts: [
        { fact: "Đang chịu áp lực dự án Daifuku", validFrom: "2026-12-10", status: "active", confidence: 0.9 },
      ],
      qaHighlights: [],
      stats: { totalQa: 10, totalSignals: 50, topTools: [] },
      updatedAt: new Date().toISOString(),
    });

    expect(saved.generalInterests).toEqual(["Lập trình Python", "AI & Chatbot"]);
    const rawJson = await sandbox.readTextFile(".bot/members/7918/GLOBAL_PERSONA.json");
    expect(rawJson).not.toContain("Daifuku");
    expect(rawJson).not.toContain("overload");
    expect(rawJson).not.toContain("temporalFacts");

    const hint = personaStore.formatFallbackPromptHint(await personaStore.getPersona(7918));
    expect(hint).toContain("hài hước, thẳng thắn");
    expect(hint).toContain("Lập trình Python");
    expect(hint).not.toContain("Daifuku");
  });

  it("detectImplicitCorrectionCue catches natural Vietnamese reply corrections without false positives", () => {
    expect(detectImplicitCorrectionCue("nhầm rồi em ơi, đó không phải anh")).toBe(true);
    expect(detectImplicitCorrectionCue("sai rồi bự")).toBe(true);
    expect(detectImplicitCorrectionCue("hiểu sai ý anh rồi")).toBe(true);
    expect(detectImplicitCorrectionCue("mắt kém thế, nhận nhầm rồi")).toBe(true);
    expect(detectImplicitCorrectionCue("nay trời lạnh quá nhỉ")).toBe(false);
    expect(detectImplicitCorrectionCue("ok chốt kèo 5h chiều nhé")).toBe(false);
  });

  it("/face backfill scans historical MTProto photos idempotently into Visual Memory with zero disk photo bloat", async () => {
    const sandbox = await makeTempSandbox();
    const store = new KnowledgeStore(sandbox);
    await store.init();
    const audit = new AuditLogger(sandbox);
    const memoryDb = new GroupMemoryDb(sandbox);
    const mediaMemory = new MediaMemoryStore(memoryDb);
    const faceStore = new GlobalFaceStore(sandbox);
    const faceConsent = new FaceConsentManager(new Set([6155]));
    const roster = new MemberRosterStore(sandbox);

    const vuVec = l2Normalize(new Float32Array([1, 0, 0, 0, 0, 0, 0, 0]));
    faceStore.registerTemplate({
      userId: 7918,
      username: "vuta19",
      displayName: "Vu Tran",
      embedding: vuVec,
      registeredById: 6155,
      registeredByName: "@huynhnv135",
    });

    const commands = new Map<string, (ctx: Context) => Promise<void>>();
    const mockBot = {
      command: (name: string, fn: (ctx: Context) => Promise<void>) => commands.set(name, fn),
      callbackQuery: () => undefined,
      on: () => undefined,
    } as unknown as Bot;

    const replies: string[] = [];
    registerFaceCommands(mockBot, {
      faceIdEngine: {
        modelName: "mock-antelopev2",
        isReady: true,
        extractFaces: async () => [
          {
            bbox: { x1: 10, y1: 10, x2: 100, y2: 100 },
            score: 0.95,
            landmarks: [
              { x: 30, y: 30 },
              { x: 70, y: 30 },
              { x: 50, y: 50 },
              { x: 35, y: 75 },
              { x: 65, y: 75 },
            ],
            embedding: vuVec,
          },
        ],
        dispose: async () => undefined,
      },
      faceStore,
      faceConsent,
      store,
      memberRoster: roster,
      adminGuard: {} as never,
      sandbox,
      audit,
      mediaMemory,
      fetchRecentGroupPhotos: async () => [
        {
          messageId: 9001,
          senderUserId: 6155,
          senderName: "@huynhnv135",
          caption: "ảnh ăn trưa team",
          createdAt: "2026-12-09T05:00:00.000Z",
          download: async () => Buffer.alloc(512, 0xaa),
        },
      ],
      resolveRoleOrNotify: async () => "owner",
      sendLongReply: async (_ctx, text) => {
        replies.push(text);
      },
      getDisplayName: () => "@huynhnv135",
      downloadPhotoToTemp: async () => ({ savedPath: "", absPath: "" }),
    });

    const fakeCtx = {
      chat: { id: -100555, type: "supergroup" },
      from: { id: 6155, username: "huynhnv135", first_name: "Huynh" },
      match: "backfill 5",
    } as unknown as Context;

    // 1st run indexes msg 9001 and matches @vuta19
    await commands.get("face")!(fakeCtx);
    expect(replies.at(-1)).toContain("Lập chỉ mục mới: 1 ảnh");
    expect(mediaMemory.hasMessageId(-100555, 9001)).toBe(true);
    const hits = mediaMemory.searchPhotos(-100555, { memberUserIds: [7918], limit: 3 });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.photo.telegramFileId).toBe("mtproto:-100555:9001");

    // 2nd run is 100% idempotent (skips already-indexed msg 9001!)
    await commands.get("face")!(fakeCtx);
    expect(replies.at(-1)).toContain("bỏ qua 1 ảnh đã có sẵn");

    faceStore.close();
    memoryDb.closeAll();
  });
});
