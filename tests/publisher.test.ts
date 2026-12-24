import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminGuard } from "../src/security/admin-guard.js";
import { SandboxError, SandboxFs } from "../src/security/sandbox-fs.js";
import {
  GroupPublisher,
  PublishError,
  validateHttpUrl,
  type TelegramPublishApi,
} from "../src/telegram/publisher.js";

describe("GroupPublisher", () => {
  let tmpDir: string;
  let sandbox: SandboxFs;
  let adminGuard: AdminGuard;
  let publisher: GroupPublisher;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-pub-"));
    sandbox = new SandboxFs(tmpDir);
    await sandbox.ensureRoot();
    adminGuard = new AdminGuard({
      ownerIds: new Set([1]),
      allowedGroupIds: new Set(),
      cacheTtlMs: 30_000,
      memberCooldownMs: 0,
    });
    publisher = new GroupPublisher(sandbox, adminGuard);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("validates http/https URLs and blocks dangerous schemes", () => {
    expect(validateHttpUrl("https://example.com/news").href).toBe("https://example.com/news");
    expect(() => validateHttpUrl("file:///C:/Windows/win.ini")).toThrow(PublishError);
    expect(() => validateHttpUrl("javascript:alert(1)")).toThrow(PublishError);
  });

  it("blocks link/media publish when bot is NOT group admin", async () => {
    const api: TelegramPublishApi = {
      getChatMember: vi.fn(async () => ({ status: "member" })),
      sendMessage: vi.fn(async () => ({})),
      sendPhoto: vi.fn(async () => ({})),
      sendVideo: vi.fn(async () => ({})),
      sendDocument: vi.fn(async () => ({})),
    };

    await expect(
      publisher.publishLink(api, 777, -1001, "https://example.com", "Test"),
    ).rejects.toThrow(PublishError);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("publishes link, photo, video, and document when bot IS group admin", async () => {
    await sandbox.writeBinaryFile("photos/demo.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    await sandbox.writeBinaryFile("videos/clip.mp4", Buffer.from([0x00, 0x00, 0x00, 0x18]));
    await sandbox.writeTextFile("docs/report.pdf", "%PDF-1.4 sample");

    const api: TelegramPublishApi = {
      getChatMember: vi.fn(async () => ({ status: "administrator" })),
      sendMessage: vi.fn(async () => ({})),
      sendPhoto: vi.fn(async () => ({})),
      sendVideo: vi.fn(async () => ({})),
      sendDocument: vi.fn(async () => ({})),
    };

    const url = await publisher.publishLink(api, 777, -1001, "https://example.com", "Bản tin");
    expect(url).toBe("https://example.com/");
    expect(api.sendMessage).toHaveBeenCalledOnce();

    const photoSrc = await publisher.publishPhoto(api, {
      targetChatId: -1001,
      botId: 777,
      source: "photos/demo.jpg",
      caption: "Ảnh mới",
    });
    expect(photoSrc).toBe("photos/demo.jpg");
    expect(api.sendPhoto).toHaveBeenCalledOnce();

    const videoSrc = await publisher.publishVideo(api, {
      targetChatId: -1001,
      botId: 777,
      source: "videos/clip.mp4",
      caption: "Video demo",
    });
    expect(videoSrc).toBe("videos/clip.mp4");
    expect(api.sendVideo).toHaveBeenCalledOnce();

    const fileSrc = await publisher.publishFile(api, {
      targetChatId: -1001,
      botId: 777,
      source: "docs/report.pdf",
      caption: "Báo cáo",
    });
    expect(fileSrc).toBe("docs/report.pdf");
    expect(api.sendDocument).toHaveBeenCalledOnce();
  });

  it("blocks publishing internal .bot/ files via publishFile", async () => {
    await sandbox.writeTextFile(".bot/audit.jsonl", '{"secret":true}\n');
    const api: TelegramPublishApi = {
      getChatMember: vi.fn(async () => ({ status: "administrator" })),
      sendMessage: vi.fn(async () => ({})),
      sendPhoto: vi.fn(async () => ({})),
      sendVideo: vi.fn(async () => ({})),
      sendDocument: vi.fn(async () => ({})),
    };

    await expect(
      publisher.publishFile(api, {
        targetChatId: -1001,
        botId: 777,
        source: ".bot/audit.jsonl",
      }),
    ).rejects.toThrow(SandboxError);
    expect(api.sendDocument).not.toHaveBeenCalled();
  });
});
