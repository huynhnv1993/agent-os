import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import dns from "node:dns/promises";
import * as pinnedHttp from "../src/security/pinned-http.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAiEnvelope } from "../src/ai/action-schema.js";
import { AdminGuard } from "../src/security/admin-guard.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { ExpressionService, normalizeReactionEmoji } from "../src/telegram/expression-service.js";
import { MediaLibraryStore } from "../src/telegram/media-library.js";
import { GroupPublisher, type TelegramPublishApi } from "../src/telegram/publisher.js";

const tmpDirs: string[] = [];

async function makeTempSandbox(): Promise<SandboxFs> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-express-"));
  tmpDirs.push(dir);
  const sandbox = new SandboxFs(dir, 512 * 1024);
  await sandbox.ensureRoot();
  return sandbox;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function makeMockApi(): {
  api: TelegramPublishApi;
  reactions: Array<{ chatId: number | string; messageId: number; emoji: string }>;
  stickers: string[];
  animations: string[];
  dice: string[];
  photos: string[];
} {
  const reactions: Array<{ chatId: number | string; messageId: number; emoji: string }> = [];
  const stickers: string[] = [];
  const animations: string[] = [];
  const dice: string[] = [];
  const photos: string[] = [];

  const api: TelegramPublishApi = {
    async getChatMember() {
      return { status: "administrator" };
    },
    async sendMessage() {
      return {};
    },
    async sendPhoto(_chatId, photo) {
      photos.push(typeof photo === "string" ? photo : "InputFile");
      return {};
    },
    async sendVideo() {
      return {};
    },
    async sendDocument() {
      return {};
    },
    async sendAnimation(_chatId, anim) {
      animations.push(typeof anim === "string" ? anim : "InputFile");
      return {};
    },
    async sendSticker(_chatId, sticker) {
      stickers.push(typeof sticker === "string" ? sticker : "InputFile");
      return {};
    },
    async sendDice(_chatId, emoji) {
      dice.push(emoji);
      return {};
    },
    async setMessageReaction(chatId, messageId, reaction) {
      const first = reaction[0];
      if (first && first.type === "emoji") {
        reactions.push({ chatId, messageId, emoji: first.emoji });
      }
      return true;
    },
    async getStickerSet(name) {
      if (name === "HotCherry") {
        return {
          stickers: [
            { file_id: "stk_laugh_1", emoji: "🤣" },
            { file_id: "stk_fire_1", emoji: "🔥" },
          ],
        };
      }
      return { stickers: [] };
    },
  };

  return { api, reactions, stickers, animations, dice, photos };
}

describe("ExpressionService & MediaLibraryStore", () => {
  it("normalizes Telegram reaction emojis, aliases, and Vietnamese mood keywords", () => {
    expect(normalizeReactionEmoji("🔥")).toBe("🔥");
    expect(normalizeReactionEmoji("😂")).toBe("🤣");
    expect(normalizeReactionEmoji("❤️")).toBe("❤");
    expect(normalizeReactionEmoji("cà khịa")).toBe("🌚");
    expect(normalizeReactionEmoji("cháy quá")).toBe("🔥");
    expect(normalizeReactionEmoji("unknown-non-emoji")).toBe("👍");
  });

  it("picks organic reactions for expressive Vietnamese chat and enforces cooldown", () => {
    const sandbox = new SandboxFs(os.tmpdir());
    const lib = new MediaLibraryStore(sandbox);
    const svc = new ExpressionService(sandbox, lib, undefined, { reactionCooldownMs: 30_000 });

    const r1 = svc.pickOrganicReaction(-1001, "hahaha hài vãi chưởng =]]", 10_000);
    expect(r1).not.toBeNull();

    // Within cooldown -> suppressed
    const r2 = svc.pickOrganicReaction(-1001, "chúc mừng anh em quá đỉnh!", 20_000);
    expect(r2).toBeNull();

    // After cooldown -> allowed again
    const r3 = svc.pickOrganicReaction(-1001, "toang rồi server sập!", 45_000);
    expect(r3).not.toBeNull();

    // Commands never get organic reactions
    const r4 = svc.pickOrganicReaction(-1002, "/meme haha", 10_000);
    expect(r4).toBeNull();
  });

  it("auto-learns stickers/GIFs, searches by accent-insensitive tags, and persists sticker packs", async () => {
    const sandbox = await makeTempSandbox();
    const lib = new MediaLibraryStore(sandbox, ["HotCherry"]);

    await lib.saveMedia(-1009, {
      id: "uniq_gif_1",
      kind: "gif",
      mediaType: "animation",
      telegramFileId: "gif_file_1",
      tags: ["cười đểu", "troll"],
      addedBy: "@huynh",
      explicit: true,
    });

    await lib.addStickerPack(-1009, "https://t.me/addstickers/MyCustomPack");

    const foundGif = await lib.findMedia(-1009, "gif", "cuoi deu");
    expect(foundGif?.telegramFileId).toBe("gif_file_1");

    const packs = await lib.getStickerPacks(-1009);
    expect(packs[0]).toBe("MyCustomPack");
    expect(packs).toContain("HotCherry");
  });

  it("sends reactions, stickers from packs, GIFs from group library, and dice cleanly", async () => {
    const sandbox = await makeTempSandbox();
    const lib = new MediaLibraryStore(sandbox, ["HotCherry"]);
    const svc = new ExpressionService(sandbox, lib);
    const mock = makeMockApi();

    // Reaction
    const reacted = await svc.reactToMessage(mock.api, -1001, 55, "😂");
    expect(reacted).toBe("🤣");
    expect(mock.reactions).toEqual([{ chatId: -1001, messageId: 55, emoji: "🤣" }]);

    // Sticker matched by Vietnamese mood from official pack HotCherry
    const stk = await svc.sendSticker(mock.api, -1001, "cháy quá", 55);
    expect(stk?.source).toBe("pack:HotCherry");
    expect(mock.stickers).toEqual(["stk_fire_1"]);

    // GIF fallback to animated sticker when no GIFs exist yet
    const gifFallback = await svc.sendGif(mock.api, -1001, "cười", undefined, 55);
    expect(gifFallback?.source).toContain("animated_sticker:");

    // Save a GIF -> now sends real GIF directly
    await lib.saveMedia(-1001, {
      id: "g1",
      kind: "gif",
      mediaType: "animation",
      telegramFileId: "real_gif_id",
      tags: ["toang"],
      addedBy: "@huynh",
      explicit: true,
    });
    const gifHit = await svc.sendGif(mock.api, -1001, "toang", "Toang thật rồi", 55);
    expect(gifHit?.source).toBe("group_library");
    expect(mock.animations).toEqual(["real_gif_id"]);

    // Dice
    const d = await svc.sendDice(mock.api, -1001, "🎯", 55);
    expect(d).toBe("🎯");
    expect(mock.dice).toEqual(["🎯"]);
  });

  it("parses and executes all expressive AI actions cleanly for members", async () => {
    const envelope = parseAiEnvelope(
      JSON.stringify({
        reply: "Căng đét luôn anh em!",
        actions: [
          { type: "react_message", emoji: "🔥" },
          { type: "send_sticker", mood: "cười" },
          { type: "send_dice", emoji: "🎰" },
        ],
      }),
    );
    expect(envelope.actions).toHaveLength(3);

    const sandbox = await makeTempSandbox();
    const store = new KnowledgeStore(sandbox);
    await store.init();
    const audit = new AuditLogger(sandbox);
    const guard = new AdminGuard({
      ownerIds: new Set(),
      allowedGroupIds: new Set(),
      cacheTtlMs: 1000,
      memberCooldownMs: 0,
    });
    const publisher = new GroupPublisher(sandbox, guard);
    const lib = new MediaLibraryStore(sandbox, ["HotCherry"]);
    const svc = new ExpressionService(sandbox, lib);
    const executor = new ActionExecutor(sandbox, store, publisher, audit, undefined, svc);
    const mock = makeMockApi();

    const summary = await executor.executeAll(envelope.actions, {
      api: mock.api,
      botId: 999,
      chatId: -1001,
      messageId: 77,
      isGroupChat: true,
      userId: 123,
      displayName: "@member",
      role: "member",
    });

    // Natural execution: zero robotic status lines appended
    expect(summary.lines).toHaveLength(0);
    expect(mock.reactions).toEqual([{ chatId: -1001, messageId: 77, emoji: "🔥" }]);
    expect(mock.stickers).toEqual(["stk_laugh_1"]);
    expect(mock.dice).toEqual(["🎰"]);
    vi.restoreAllMocks();
  });

  it("uploads downloaded public meme bytes as InputFile instead of raw URL and falls back cleanly on HTTP failure", async () => {
    const sandbox = await makeTempSandbox();
    const lib = new MediaLibraryStore(sandbox, ["HotCherry"]);
    const svc = new ExpressionService(sandbox, lib);
    const mock = makeMockApi();

    // Case 1: meme-api returns an image URL -> service downloads bytes and uploads InputFile
    const fakeJpeg = Buffer.alloc(1024, 0xff);
    vi.spyOn(dns, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
    const download = vi.spyOn(pinnedHttp, "requestPinnedUrl")
      .mockResolvedValueOnce(new Response(fakeJpeg, { status: 200, headers: { "content-type": "image/jpeg" } }));
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ url: "https://media.test/test-meme.jpg", title: "Funny meme", nsfw: false }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    const sent = await svc.sendMeme(mock.api, -1001, {});
    expect(sent?.source).toBe("public_meme_api");
    expect(mock.photos).toEqual(["InputFile"]);
    expect(download).toHaveBeenCalledWith("https://media.test/test-meme.jpg", expect.objectContaining({ addresses: [{ address: "93.184.216.34" }] }));

    // Case 2: remote image returns 403 -> gracefully falls back to animated sticker (no crash)
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ url: "https://media.test/blocked.jpg", title: "Blocked", nsfw: false }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    download.mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));

    const fallback = await svc.sendMeme(mock.api, -1001, {});
    expect(fallback?.source).toContain("sticker_fallback:");
    expect(mock.stickers.length).toBeGreaterThanOrEqual(1);

    vi.restoreAllMocks();
  });
});
