import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildAgentPrompt } from "../src/ai/prompt-builder.js";
import { selectToolGroups } from "../src/ai/tool-router.js";
import { AdminGuard } from "../src/security/admin-guard.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { buildSafeChildEnv, EgressSanitizer } from "../src/security/egress-sanitizer.js";
import { MetricsStore } from "../src/security/metrics-store.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { DatasetExporter } from "../src/storage/dataset-exporter.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { GroupPublisher, validateHttpUrl, type TelegramPublishApi } from "../src/telegram/publisher.js";

const tempDirs: string[] = [];
const openDbs: GroupMemoryDb[] = [];

async function makeSandbox(): Promise<SandboxFs> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-sec-"));
  tempDirs.push(dir);
  const sandbox = new SandboxFs(dir);
  await sandbox.ensureRoot();
  return sandbox;
}

afterEach(async () => {
  for (const db of openDbs.splice(0)) {
    db.closeAll();
  }
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

describe("Layer 1 — Global EgressSanitizer", () => {
  it("masks runtime secrets, Telegram bot URLs, JWTs, PEM keys, and Windows/POSIX host paths", () => {
    const fakeToken = `9876543210:${"A".repeat(35)}`;
    const fakeApiKey = `sk-proxy-${"b".repeat(36)}`;
    const fakeSession = `1B${"A".repeat(160)}`;
    const sanitizer = new EgressSanitizer({
      secrets: [
        { value: fakeToken, placeholder: "[REDACTED_TG_TOKEN]" },
        { value: fakeApiKey, placeholder: "[REDACTED_API_KEY]" },
        { value: "https://proxy.example.com/v1", placeholder: "[INTERNAL_API_ENDPOINT]" },
        { value: fakeSession, placeholder: "[REDACTED_TG_SESSION]" },
      ],
      localRootPaths: ["C:\\Users\\HuynhNV\\Documents\\antigravity\\nifty-rutherford\\workspace"],
    });

    const dirty = [
      `Fetch failed for https://api.telegram.org/file/bot${fakeToken}/photos/file_1.jpg`,
      `Proxy https://proxy.example.com/v1 rejected ${fakeApiKey}`,
      `Session: ${fakeSession}`,
      "File: C:\\Users\\HuynhNV\\Documents\\antigravity\\nifty-rutherford\\workspace\\uploads\\ref.jpg",
      "Brain: C:\\Users\\HuynhNV\\.gemini\\antigravity-cli\\brain\\uuid\\img.png",
      "JWT: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ==\n-----END PRIVATE KEY-----",
    ].join("\n");

    const cleaned = sanitizer.sanitize(dirty);
    expect(cleaned).not.toContain(fakeToken);
    expect(cleaned).not.toContain(fakeApiKey.slice(0, 17));
    expect(cleaned).not.toContain("proxy.example.com");
    expect(cleaned).not.toContain(fakeSession);
    expect(cleaned).not.toContain("HuynhNV");
    expect(cleaned).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(cleaned).not.toContain("MIIEvQIBADANBgkqhki");
    expect(cleaned).toContain("[REDACTED_TG_TOKEN]");
    expect(cleaned).toContain("[REDACTED_API_KEY]");
    expect(cleaned).toContain("[INTERNAL_API_ENDPOINT]");
    expect(cleaned).not.toContain(".gemini");
    expect(cleaned).toContain("[REDACTED_TG_SESSION]");
    expect(cleaned).toContain("File: [LOCAL_PATH]");
    expect(cleaned).toContain("Brain: [LOCAL_PATH]");
    expect(cleaned).toContain("[REDACTED_JWT]");
    expect(cleaned).toContain("[REDACTED_PRIVATE_KEY]");
  });

  it("strips internal .bot paths in sanitizeError", () => {
    const sanitizer = new EgressSanitizer();
    const err = new Error("ENOENT: C:\\Users\\HuynhNV\\app\\.bot\\groups\\m1001\\MEMORY.md");
    const safe = sanitizer.sanitizeError(err);
    expect(safe).not.toContain("HuynhNV");
    expect(safe).not.toContain("MEMORY.md");
  });
});

describe("Layer 2 — Safe Child Process Environment", () => {
  it("strips all Telegram, OpenAI, Gemini, Giphy, Tenor, and Owner secrets from child env", () => {
    const safeEnv = buildSafeChildEnv({
      PATH: "C:\\Windows\\System32",
      USERPROFILE: "C:\\Users\\HuynhNV",
      TELEGRAM_BOT_TOKEN: "123:secret",
      TELEGRAM_API_ID: "12345678",
      TELEGRAM_API_HASH: "c".repeat(32),
      TELEGRAM_SESSION_STRING: "1BAAAA...",
      OPENAI_API_KEY: "sk-proxy-xxx",
      OPENAI_BASE_URL: "https://proxy.example.com/v1",
      GEMINI_API_KEY: "AIzaSySecret",
      GIPHY_API_KEY: "giphy123",
      OWNER_TELEGRAM_IDS: "100000001",
    });

    expect(safeEnv.PATH).toBe("C:\\Windows\\System32");
    expect(safeEnv.USERPROFILE).toBe("C:\\Users\\HuynhNV");
    expect(safeEnv.NO_COLOR).toBe("1");
    expect(safeEnv.TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(safeEnv.TELEGRAM_API_HASH).toBeUndefined();
    expect(safeEnv.TELEGRAM_SESSION_STRING).toBeUndefined();
    expect(safeEnv.OPENAI_API_KEY).toBeUndefined();
    expect(safeEnv.OPENAI_BASE_URL).toBeUndefined();
    expect(safeEnv.GEMINI_API_KEY).toBeUndefined();
    expect(safeEnv.GIPHY_API_KEY).toBeUndefined();
    expect(safeEnv.OWNER_TELEGRAM_IDS).toBeUndefined();
  });
});

describe("Layer 3 — Prompt Confidentiality Firewall & Natural Member Routing", () => {
  it("injects non-overridable system confidentiality rules and routes casual Vietnamese member questions to inspect_member", () => {
    const prompt = buildAgentPrompt({
      botWakeName: "Cục Súc",
      rulesMarkdown: "# Rules",
      memoryMarkdown: "# Memory",
      attachedImagePath: "uploads/ref-1.jpg",
      attachedImageAbsPath: "C:\\Users\\HuynhNV\\workspace\\uploads\\ref-1.jpg",
      callerName: "@huynhnv135",
      callerIsAdmin: true,
      allowActions: true,
      userPrompt: "em thấy a tuấn thế nào bự ơi",
    });

    expect(prompt).toContain("QUY TẮC BẢO MẬT HỆ THỐNG");
    expect(prompt).toContain("TUYỆT ĐỐI KHÔNG nhắc lại hay in đường dẫn này ra câu trả lời");
    expect(prompt).toContain('"type": "inspect_member"');

    // Casual Vietnamese member inquiry triggers member_intel for Admin/Owner, NOT for Member
    expect(
      selectToolGroups({ userPrompt: "em thấy a tuấn thế nào bự ơi", callerIsAdmin: true }),
    ).toContain("member_intel");
    expect(
      selectToolGroups({ userPrompt: "em thấy a tuấn thế nào bự ơi", callerIsAdmin: false }),
    ).not.toContain("member_intel");
  });
});

describe("Layer 4 — .bot/ Isolation, Per-Group Exports Lock & Publisher SSRF Guard", () => {
  it("blocks AI read_file/list_dir/write_file on .bot/ and isolates exports inside .bot/groups/<chatId>/exports/", async () => {
    const sandbox = await makeSandbox();
    const store = new KnowledgeStore(sandbox);
    await store.init();
    const audit = new AuditLogger(sandbox);
    const adminGuard = new AdminGuard({
      ownerIds: new Set([100000001]),
      allowedGroupIds: new Set(),
      cacheTtlMs: 60_000,
      memberCooldownMs: 0,
    });
    const fakeApi = {
      async getChatMember() {
        return { status: "administrator" };
      },
      async sendMessage() {
        return {};
      },
      async sendPhoto() {
        return {};
      },
      async sendVideo() {
        return {};
      },
      async sendDocument() {
        return {};
      },
    } as unknown as TelegramPublishApi;

    const db = new GroupMemoryDb(sandbox);
    openDbs.push(db);
    await db.recordInteraction({
      chatId: -100111,
      userId: 101,
      speaker: "@huynhnv135",
      kind: "qa",
      question: "Quy trình deploy nhóm A là gì?",
      answer: "Chạy test rồi build.",
    });

    const exporter = new DatasetExporter(sandbox, db);
    const exported = await exporter.exportDataset(-100111, "qa", "jsonl");
    expect(exported.relativePath.startsWith(".bot/groups/m100111/exports/")).toBe(true);

    // Cross-group member /postfile attempting to share another group's export is blocked!
    await expect(sandbox.resolveReadableFile(exported.relativePath)).rejects.toThrow(/nội bộ/i);

    // Even a Group Admin using AI read_file / list_dir / write_file on `.bot/` is blocked!
    const executor = new ActionExecutor(sandbox, store, new GroupPublisher(sandbox, adminGuard), audit);
    const res = await executor.executeAll(
      [
        { type: "read_file", path: ".bot/audit.jsonl" },
        { type: "list_dir", path: ".bot/groups" },
        { type: "write_file", path: ".bot/RULES.md", content: "hacked" },
      ],
      {
        api: fakeApi,
        botId: 1,
        chatId: -100222,
        isGroupChat: true,
        userId: 999,
        displayName: "@adminB",
        role: "admin",
      },
    );
    expect(res.results).toEqual(["read_file", "list_dir", "write_file"].map(tool => ({ tool, status: "failed" })));
    expect(res.observations.every(o => o.output.includes("thư mục nội bộ"))).toBe(true);
    expect(res.lines.length).toBe(3);
    expect(res.lines.every((l) => l.includes("thư mục nội bộ"))).toBe(true);

    // Publisher SSRF guard blocks localhost and RFC1918 / metadata IPs
    expect(() => validateHttpUrl("http://127.0.0.1:8080/admin")).toThrow(/nội bộ/i);
    expect(() => validateHttpUrl("http://localhost/env")).toThrow(/nội bộ/i);
    expect(() => validateHttpUrl("http://169.254.169.254/latest/meta-data/")).toThrow(/nội bộ/i);
    expect(validateHttpUrl("https://example.com/ok").hostname).toBe("example.com");
  });
});

describe("Layer 5 — Tiered Metrics Visibility & Sanitized Error Storage", () => {
  it("hides provider/workers/lastError from regular members and sanitizes errors for admins/owners", () => {
    const sanitizer = new EgressSanitizer({
      secrets: [{ value: "sk-proxy-secret1234567890", placeholder: "[REDACTED_API_KEY]" }],
    });
    const metrics = new MetricsStore(undefined, sanitizer);
    metrics.recordTurn({
      chatId: -100111,
      provider: "agy",
      durationMs: 1200,
      reactSteps: 1,
      tools: ["web_search"],
      ok: false,
      error: "Failed at C:\\Users\\HuynhNV\\app using sk-proxy-secret1234567890",
    });

    const memberReport = metrics.formatReport(-100111, 2, false);
    expect(memberReport).not.toContain("Provider:");
    expect(memberReport).not.toContain("Workers");
    expect(memberReport).not.toContain("Lỗi gần nhất:");

    const ownerReport = metrics.formatReport(-100111, 2, true);
    expect(ownerReport).toContain("Provider: agy:1");
    expect(ownerReport).toContain("Lỗi gần nhất:");
    expect(ownerReport).not.toContain("HuynhNV");
    expect(ownerReport).not.toContain("sk-proxy-secret1234567890");
    expect(ownerReport).toContain("[REDACTED_API_KEY]");
  });
});
