import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GroupThreadTracker } from "../src/ai/thread-tracker.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GlobalFaceStore } from "../src/storage/face-store.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { extractWakePrompt } from "../src/telegram/commands.js";
import { EngagementEngine } from "../src/telegram/engagement-engine.js";
import {
  FaceConsentManager,
  formatSpatialFaceContextForPrompt,
} from "../src/telegram/face-consent.js";
import {
  annotateFaceSlotsToSandbox,
  buildFaceAnnotationSvg,
  computePaddedCropRect,
  cropFaceSlotsToSandbox,
  hasVisualAnaphoraCue,
  isFaceIdentificationQuery,
  isPhotoQuestionOrTask,
  resolveCropTargetSlots,
} from "../src/telegram/photo-tools.js";
import type { GroupPublisher } from "../src/telegram/publisher.js";

function makeBasisVec(dimIdx: number, dim = 512): Float32Array {
  const vec = new Float32Array(dim);
  vec[dimIdx % dim] = 1;
  return vec;
}

function makeExactCosineVec(target: Float32Array, orthogonal: Float32Array, cosine: number): Float32Array {
  const sinPart = Math.sqrt(Math.max(0, 1 - cosine * cosine));
  const out = new Float32Array(target.length);
  for (let i = 0; i < target.length; i += 1) {
    out[i] = target[i]! * cosine + orthogonal[i]! * sinPart;
  }
  return out;
}

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function makeTempSandbox(): Promise<SandboxFs> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-v8-"));
  tempDirs.push(dir);
  return new SandboxFs(dir, 512_000);
}

describe("v8 Multimodal Photo Engagement, Visual Working Memory, Spatial Biometrics & crop_face", () => {
  it("ADR-2: detects visual anaphora cues precisely without false positives on ordinary text", () => {
    expect(hasVisualAnaphoraCue("trong ảnh còn anh đó, tìm và crop ảnh cho a")).toBe(true);
    expect(hasVisualAnaphoraCue("có ai trong ảnh vậy ?")).toBe(true);
    expect(hasVisualAnaphoraCue("còn ai nữa em ?")).toBe(true);
    expect(hasVisualAnaphoraCue("đây có phải chủ tịt không ?")).toBe(true);
    expect(hasVisualAnaphoraCue("cắt mặt người bên phải ra cho anh")).toBe(true);

    expect(hasVisualAnaphoraCue("chiều nay ăn gì nhỉ")).toBe(false);
    expect(hasVisualAnaphoraCue("hôm nay trời lạnh quá")).toBe(false);
    expect(hasVisualAnaphoraCue("ok chốt kèo nha")).toBe(false);
  });

  it("ADR-2: anchors recent photos to active threads with TTL and prevents cross-thread photo bleed", async () => {
    const tracker = new GroupThreadTracker();
    const t0 = 1_700_000_000_000;

    const tidA = await tracker.ingestMessage({
      chatId: -1001,
      messageId: 101,
      userId: 11,
      speaker: "@huynhnv135",
      text: "[Đã gửi ảnh] có ai trong ảnh vậy ?",
      photoFileId: "file_photo_A",
      photoCaption: "có ai trong ảnh vậy ?",
      nowMs: t0,
    });

    // Follow-up from same user within 30s resolves Photo A
    const resolved = tracker.resolveRecentPhoto(-1001, {
      activeThreadId: tidA,
      speakerUserId: 11,
      nowMs: t0 + 30_000,
    });
    expect(resolved?.fileId).toBe("file_photo_A");

    // Still retained at 4 minutes (10m TTL for multi-user diagram follow-ups)
    const stillFresh = tracker.resolveRecentPhoto(-1001, {
      activeThreadId: tidA,
      speakerUserId: 11,
      nowMs: t0 + 4 * 60_000,
    });
    expect(stillFresh?.fileId).toBe("file_photo_A");

    // Expired after 11 minutes -> returns null
    const expired = tracker.resolveRecentPhoto(-1001, {
      activeThreadId: tidA,
      speakerUserId: 11,
      nowMs: t0 + 11 * 60_000,
    });
    expect(expired).toBeNull();
  });

  it("ADR-3: isolates model_id embeddings, sorts faces spatially left-to-right, and guards candidate margin", async () => {
    const sandbox = await makeTempSandbox();
    const storeV2 = new GlobalFaceStore(sandbox, ".bot/faces.sqlite", "antelopev2");
    const storeSc = new GlobalFaceStore(sandbox, ".bot/faces.sqlite", "buffalo_sc");

    const vecVu = makeBasisVec(1);
    const vecHuynh = makeBasisVec(2);
    const vecNoise = makeBasisVec(99);

    // Register in buffalo_sc — must NOT leak into antelopev2
    storeSc.registerTemplate({
      userId: 101,
      username: "vuta19",
      displayName: "Vu Tran",
      embedding: vecVu,
      registeredById: 1,
      registeredByName: "owner",
    });
    expect(storeV2.hasAnyTemplates()).toBe(false);

    // Register ONLY 1 user in antelopev2 -> 0.36 soft candidate must NOT trigger without a 2nd user for margin
    storeV2.registerTemplate({
      userId: 202,
      username: "huynhnv135",
      displayName: "Huynh Nguyen",
      embedding: vecHuynh,
      registeredById: 1,
      registeredByName: "owner",
    });
    const probeHuynhSoft = makeExactCosineVec(vecHuynh, vecNoise, 0.36);
    const singleUserCandidate = storeV2.analyzeDetectedFaces(
      [{ bbox: { x1: 200, y1: 40, x2: 260, y2: 110 }, embedding: probeHuynhSoft }],
      { includeBorderline: true, includeCandidate: true },
    );
    expect(singleUserCandidate[0]?.match).toBeNull();

    // Now add a 2nd user (Vu Tran) -> margin over #2 is +0.36 (>= 0.14), so candidate activates ONLY when includeCandidate=true
    storeV2.registerTemplate({
      userId: 101,
      username: "vuta19",
      displayName: "Vu Tran",
      embedding: vecVu,
      registeredById: 1,
      registeredByName: "owner",
    });

    // Pass faces out of spatial order (right face first, left face second, unrecognized middle face third)
    const detected = [
      { bbox: { x1: 220, y1: 50, x2: 270, y2: 110 }, embedding: probeHuynhSoft },
      { bbox: { x1: 40, y1: 40, x2: 90, y2: 100 }, embedding: makeExactCosineVec(vecVu, vecNoise, 0.65) },
      { bbox: { x1: 130, y1: 45, x2: 180, y2: 105 }, embedding: makeBasisVec(77) },
    ];

    // Strict identifyFaces (used by Hard Consent Gate) MUST only return high (>= 0.48) -> Vu only!
    const strictMatches = storeV2.identifyFaces(detected);
    expect(strictMatches.map((m) => m.username)).toEqual(["vuta19"]);

    // Spatial analysis with includeCandidate=true sees ALL 3 faces sorted left -> middle -> right!
    const slots = storeV2.analyzeDetectedFaces(detected, {
      includeBorderline: true,
      includeCandidate: true,
    });
    expect(slots).toHaveLength(3);
    expect(slots[0]!.positionLabel).toBe("bên trái");
    expect(slots[0]!.match?.username).toBe("vuta19");
    expect(slots[0]!.match?.confidence).toBe("high");

    expect(slots[1]!.positionLabel).toBe("ở giữa");
    expect(slots[1]!.match).toBeNull();

    expect(slots[2]!.positionLabel).toBe("bên phải");
    expect(slots[2]!.match?.username).toBe("huynhnv135");
    expect(slots[2]!.match?.confidence).toBe("candidate");

    // Prompt formatter shows all 3 faces, hedges candidate, and applies shield ONLY to confirmed other (@vuta19)
    const promptCtx = formatSpatialFaceContextForPrompt(slots, 202, "@huynhnv135", "full")!;
    expect(promptCtx).toContain("TỔNG CỘNG 3 khuôn mặt");
    expect(promptCtx).toContain("Mặt #1 (bên trái): XÁC NHẬN là @vuta19");
    expect(promptCtx).toContain("Mặt #2 (ở giữa): Chưa khớp");
    expect(promptCtx).toContain("Mặt #3 (bên phải): NGHI NGỜ KHẢ NĂNG CAO là @huynhnv135");
    expect(promptCtx).toContain("crop_face");

    storeV2.close();
    storeSc.close();
  });

  it("ADR-4: crops face pixels cleanly inside sandbox and enforces Consent Gate for other confirmed members", async () => {
    const sandbox = await makeTempSandbox();
    const store = new KnowledgeStore(sandbox);
    const audit = new AuditLogger(sandbox);
    const faceStore = new GlobalFaceStore(sandbox, ".bot/faces.sqlite", "antelopev2");
    const faceConsent = new FaceConsentManager(new Set([999]));

    // Create a real 320x240 JPEG inside sandbox/uploads/
    await fs.mkdir(path.resolve(sandbox.rootDir, "uploads"), { recursive: true });
    const srcRel = "uploads/test-two-people.jpg";
    const srcAbs = path.resolve(sandbox.rootDir, srcRel);
    await sharp({
      create: { width: 320, height: 240, channels: 3, background: { r: 80, g: 120, b: 160 } },
    })
      .jpeg()
      .toFile(srcAbs);

    const vecVu = makeBasisVec(11);
    const vecHuynh = makeBasisVec(22);
    faceStore.registerTemplate({
      userId: 101,
      username: "vuta19",
      displayName: "Vu Tran",
      embedding: vecVu,
      registeredById: 999,
      registeredByName: "owner",
    });
    faceStore.registerTemplate({
      userId: 202,
      username: "huynhnv135",
      displayName: "Huynh Nguyen",
      embedding: vecHuynh,
      registeredById: 999,
      registeredByName: "owner",
    });

    const mockFaceEngine = {
      modelName: "mock-antelopev2",
      modelId: "antelopev2",
      isReady: true,
      extractFaces: vi.fn(async () => [
        {
          bbox: { x1: 30, y1: 40, x2: 110, y2: 130 },
          score: 0.95,
          landmarks: [
            { x: 50, y: 70 },
            { x: 90, y: 70 },
            { x: 70, y: 90 },
            { x: 55, y: 110 },
            { x: 85, y: 110 },
          ] as [
            { x: number; y: number },
            { x: number; y: number },
            { x: number; y: number },
            { x: number; y: number },
            { x: number; y: number },
          ],
          embedding: vecVu,
        },
        {
          bbox: { x1: 190, y1: 50, x2: 270, y2: 140 },
          score: 0.94,
          landmarks: [
            { x: 210, y: 80 },
            { x: 250, y: 80 },
            { x: 230, y: 100 },
            { x: 215, y: 120 },
            { x: 245, y: 120 },
          ] as [
            { x: number; y: number },
            { x: number; y: number },
            { x: number; y: number },
            { x: number; y: number },
            { x: number; y: number },
          ],
          embedding: vecHuynh,
        },
      ]),
      dispose: vi.fn(async () => undefined),
    };

    const publishPhoto = vi.fn(async () => ({ messageId: 1 }));
    const mockPublisher = { publishPhoto } as unknown as GroupPublisher;
    const sendMessage = vi.fn(async () => ({ message_id: 2 }));
    const mockApi = { sendMessage, sendPhoto: vi.fn(async () => ({ message_id: 3 })) } as unknown as Parameters<
      ActionExecutor["executeAll"]
    >[1]["api"];

    const executor = new ActionExecutor(
      sandbox,
      store,
      mockPublisher,
      audit,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mockFaceEngine,
      faceStore,
      faceConsent,
    );

    // 1. Huynh (202) asks to crop HIS OWN face -> executes immediately, NO consent gate!
    const resSelf = await executor.executeAll(
      [{ type: "crop_face", source: srcRel, target: "self" }],
      {
        api: mockApi,
        botId: 1,
        chatId: -1005,
        messageId: 50,
        isGroupChat: true,
        userId: 202,
        username: "huynhnv135",
        displayName: "Huynh",
        role: "owner",
      },
    );
    expect(publishPhoto).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(resSelf.lines[0]).toContain("Đã cắt & gửi 1 ảnh khuôn mặt");

    // 2. Huynh (202) asks to crop @vuta19's face -> BLOCKED behind Consent Gate!
    const resOther = await executor.executeAll(
      [{ type: "crop_face", source: srcRel, target: "@vuta19" }],
      {
        api: mockApi,
        botId: 1,
        chatId: -1005,
        messageId: 51,
        isGroupChat: true,
        userId: 202,
        username: "huynhnv135",
        displayName: "Huynh",
        role: "owner",
      },
    );
    expect(publishPhoto).toHaveBeenCalledTimes(1); // still 1, held!
    expect(sendMessage).toHaveBeenCalledTimes(1); // sent Inline Keyboard consent prompt!
    expect(resOther.lines[0]).toContain("xin phép");

    // 3. Direct helper check: computePaddedCropRect + cropFaceSlotsToSandbox
    const edgeRect = computePaddedCropRect({ x1: 0, y1: 0, x2: 40, y2: 50 }, 320, 240, 0.5);
    expect(edgeRect.left).toBe(0);
    expect(edgeRect.top).toBe(0);
    expect(edgeRect.width).toBeGreaterThan(40);
    const targetRes = resolveCropTargetSlots(
      faceStore.analyzeDetectedFaces(await mockFaceEngine.extractFaces(srcAbs)),
      { target: "bên phải", senderUserId: 202 },
    );
    expect(targetRes.selected).toHaveLength(1);
    expect(targetRes.selected[0]!.index).toBe(2);
    const cropped = await cropFaceSlotsToSandbox(sandbox, srcAbs, targetRes.selected);
    expect(cropped).toHaveLength(1);
    expect(cropped[0]!.bytes).toBeGreaterThan(500);

    faceStore.close();
  });

  it("ADR-1: photo question detector + Tier-2 HANDOFF on photo captions in social mode (blocked in lurker)", async () => {
    expect(isPhotoQuestionOrTask("có ai trong ảnh vậy ?")).toBe(true);
    expect(isPhotoQuestionOrTask("đây có phải chủ tịt không ?")).toBe(true);
    expect(isPhotoQuestionOrTask("hoàng hôn hôm nay đẹp ghê")).toBe(false);

    const mockProvider = {
      generate: vi.fn(async (prompt: string) => {
        expect(prompt).toContain("HANDOFF");
        return { text: JSON.stringify({ score: 9, action: "HANDOFF", emoji: "👀" }) };
      }),
    };
    const engine = new EngagementEngine(mockProvider as never, { jitterMinMs: 0, jitterMaxMs: 0 });
    engine.recordHumanMessage(-1009);

    // Deterministic 0ms photo question fast-path in social mode (no LLM call needed!)
    const socialDecision = await engine.evaluateTier2({
      chatId: -1009,
      mode: "social",
      limitPer30MinOverride: "unlimited",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      text: "[Gửi ảnh kèm chú thích]: có ai trong ảnh vậy ?",
      recentTurns: [],
      isPhotoCaptionOnly: true,
    });
    expect(socialDecision.action).toBe("HANDOFF");
    expect(socialDecision.reason).toBe("photo_question_handoff");
    expect(mockProvider.generate).not.toHaveBeenCalled();

    // In lurker mode, photo question falls back to LLM scorer and is clamped to REACT_ONLY (never HANDOFF!)
    engine.recordHumanMessage(-1010);
    engine.recordHumanMessage(-1010);
    const lurkerDecision = await engine.evaluateTier2({
      chatId: -1010,
      mode: "lurker",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      text: "[Gửi ảnh kèm chú thích]: có ai trong ảnh vậy ?",
      recentTurns: [],
      isPhotoCaptionOnly: true,
    });
    expect(lurkerDecision.action).toBe("REACT_ONLY");
    expect(mockProvider.generate).toHaveBeenCalledTimes(1);
  });

  it("Wake Guard: ignores other-bot vocatives and 3rd-person mentions while preserving direct calls", () => {
    const aliases = ["Cục Súc", "bé bự", "bự"];
    // Must NOT wake when addressing another bot or comparing/mentioning 3rd-person
    expect(extractWakePrompt("Cáp ơi em\nCó làm đc như bự ko. Nhânn diện và ghi nhớ ảnh.", aliases, "cuc_suc_local_bot", false)).toBeNull();
    expect(extractWakePrompt(". Ý là ông Huỳnh và bự xứng đáng ăn hả.", aliases, "cuc_suc_local_bot", false)).toBeNull();
    expect(extractWakePrompt("@Cap_Tan_Bot mày giỏi hơn bự không", aliases, "cuc_suc_local_bot", false)).toBeNull();

    // Must STILL wake on real direct calls
    expect(extractWakePrompt("có ai trong ảnh này thế bự", aliases, "cuc_suc_local_bot", false)).toBe("có ai trong ảnh này thế bự");
    expect(extractWakePrompt("đây là em nhật nhé bự, hãy lưu lại", aliases, "cuc_suc_local_bot", false)).toBe("đây là em nhật nhé bự, hãy lưu lại");
    expect(extractWakePrompt("mà trong này có 10 người nhé bự", aliases, "cuc_suc_local_bot", false)).toBe("mà trong này có 10 người nhé bự");
    expect(extractWakePrompt("bự ơi", aliases, "cuc_suc_local_bot", false)).toBe("bự ơi");
  });

  it("register_face AI action: resolves roster member, enforces RBAC, writes real vector, and caches photo embeddings", async () => {
    const sandbox = await makeTempSandbox();
    const store = new KnowledgeStore(sandbox);
    const audit = new AuditLogger(sandbox);
    const faceStore = new GlobalFaceStore(sandbox, ".bot/faces.sqlite", "antelopev2");
    const roster = new MemberRosterStore(sandbox);
    await roster.recordMember(-1005, {
      userId: 404316928,
      username: "nhatnl",
      displayName: "Long Nhat Nguyen",
    });

    await fs.mkdir(path.resolve(sandbox.rootDir, "uploads"), { recursive: true });
    const srcRel = "uploads/nhat-selfie.jpg";
    await sharp({
      create: { width: 200, height: 200, channels: 3, background: { r: 100, g: 100, b: 100 } },
    })
      .jpeg()
      .toFile(path.resolve(sandbox.rootDir, srcRel));

    const vecNhat = makeBasisVec(42);
    const mockFaceEngine = {
      modelName: "mock-antelopev2",
      modelId: "antelopev2",
      isReady: true,
      extractFaces: vi.fn(async () => [
        {
          bbox: { x1: 40, y1: 40, x2: 140, y2: 150 },
          score: 0.92,
          landmarks: [
            { x: 60, y: 70 },
            { x: 110, y: 70 },
            { x: 85, y: 95 },
            { x: 65, y: 120 },
            { x: 105, y: 120 },
          ] as [
            { x: number; y: number },
            { x: number; y: number },
            { x: number; y: number },
            { x: number; y: number },
            { x: number; y: number },
          ],
          embedding: vecNhat,
        },
      ]),
      dispose: vi.fn(async () => undefined),
    };

    const mockPublisher = { publishPhoto: vi.fn() } as unknown as GroupPublisher;
    const mockApi = { sendMessage: vi.fn(), sendPhoto: vi.fn() } as unknown as Parameters<
      ActionExecutor["executeAll"]
    >[1]["api"];

    const executor = new ActionExecutor(
      sandbox,
      store,
      mockPublisher,
      audit,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      roster,
      undefined,
      undefined,
      mockFaceEngine,
      faceStore,
      undefined,
    );

    // 1. Regular member CANNOT register another member's face
    const deniedRes = await executor.executeAll(
      [{ type: "register_face", source: srcRel, target: "em nhật" }],
      {
        api: mockApi,
        botId: 1,
        chatId: -1005,
        isGroupChat: true,
        userId: 777,
        username: "stranger",
        displayName: "Stranger",
        role: "member",
      },
    );
    expect(deniedRes.lines[0]).toContain("Chỉ Admin nhóm hoặc Chủ bot");
    expect(faceStore.hasAnyTemplates()).toBe(false);

    // 2. Admin / Owner registers "em nhật" -> resolves @nhatnl from roster and writes vector to SQLite!
    const okRes = await executor.executeAll(
      [{ type: "register_face", source: srcRel, target: "em nhật" }],
      {
        api: mockApi,
        botId: 1,
        chatId: -1005,
        isGroupChat: true,
        userId: 6155469621,
        username: "huynhnv135",
        displayName: "Huynh",
        role: "owner",
      },
    );
    expect(okRes.lines[0]).toContain("@nhatnl");
    expect(okRes.lines[0]).toContain("1/5");
    expect(faceStore.listRegisteredMembers().map((m) => m.username)).toEqual(["nhatnl"]);

    // 3. ThreadPhotoAnchor cache stores savedRelativePath & detectedFaces by fileId
    const tracker = new GroupThreadTracker();
    await tracker.ingestMessage({
      chatId: -1005,
      messageId: 900,
      userId: 6155469621,
      speaker: "@huynhnv135",
      text: "[Đã gửi ảnh] có ai trong này?",
      photoFileId: "file_group_10",
    });
    const fakeFaces = await mockFaceEngine.extractFaces();
    tracker.updateRecentPhotoCache(-1005, "file_group_10", {
      savedRelativePath: srcRel,
      detectedFaces: fakeFaces,
    });
    const anchor = tracker.resolveRecentPhoto(-1005, { speakerUserId: 6155469621 });
    expect(anchor?.savedRelativePath).toBe(srcRel);
    expect(anchor?.detectedFaces).toHaveLength(1);

    faceStore.close();
  });

  it("annotate_faces: generates collision-safe SVG overlay, composites real JPEG, and executes via ActionExecutor", async () => {
    expect(isFaceIdentificationQuery("có ai trong ảnh này ?")).toBe(true);
    expect(isFaceIdentificationQuery("định danh khoanh vùng giúp anh")).toBe(true);
    expect(isFaceIdentificationQuery("tìm xem có mặt ai quen không")).toBe(true);
    expect(isFaceIdentificationQuery("hôm nay ăn cơm sườn nhé")).toBe(false);

    const sandbox = await makeTempSandbox();
    const store = new KnowledgeStore(sandbox);
    const audit = new AuditLogger(sandbox);
    const faceStore = new GlobalFaceStore(sandbox, ".bot/faces.sqlite", "antelopev2");

    await fs.mkdir(path.resolve(sandbox.rootDir, "uploads"), { recursive: true });
    const srcRel = "uploads/group-annotate.jpg";
    const srcAbs = path.resolve(sandbox.rootDir, srcRel);
    await sharp({
      create: { width: 640, height: 480, channels: 3, background: { r: 220, g: 225, b: 230 } },
    })
      .jpeg()
      .toFile(srcAbs);

    const vecNhat = makeBasisVec(55);
    faceStore.registerTemplate({
      userId: 404316928,
      username: "nhatnl",
      displayName: "Long Nhat & <Test>",
      embedding: vecNhat,
      registeredById: 6155469621,
      registeredByName: "Huynh",
    });

    const slots = faceStore.analyzeDetectedFaces(
      [
        { bbox: { x1: 60, y1: 80, x2: 140, y2: 170 }, embedding: vecNhat },
        { bbox: { x1: 200, y1: 85, x2: 280, y2: 175 }, embedding: makeBasisVec(88) },
      ],
      { includeBorderline: true, includeCandidate: true },
    );

    const svg = buildFaceAnnotationSvg(640, 480, slots);
    expect(svg).toContain("&amp;"); // XML-escaped safely
    expect(svg).toContain("#1 Long Nhat");
    expect(svg).toContain("#2");

    const annotated = await annotateFaceSlotsToSandbox(sandbox, srcAbs, slots);
    expect(annotated.totalFaces).toBe(2);
    expect(annotated.matchedCount).toBe(1);
    expect(annotated.bytes).toBeGreaterThan(2_000);

    const publishPhoto = vi.fn(async () => ({ messageId: 99 }));
    const mockPublisher = { publishPhoto } as unknown as GroupPublisher;
    const mockApi = { sendMessage: vi.fn(), sendPhoto: vi.fn() } as unknown as Parameters<
      ActionExecutor["executeAll"]
    >[1]["api"];
    const mockFaceEngine = {
      modelName: "mock",
      modelId: "antelopev2",
      isReady: true,
      extractFaces: vi.fn(async () => []),
      dispose: vi.fn(async () => undefined),
    };

    const executor = new ActionExecutor(
      sandbox,
      store,
      mockPublisher,
      audit,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mockFaceEngine,
      faceStore,
      undefined,
    );

    // Passing cachedDetectedFaces skips extractFaces completely (0ms!)
    await executor.executeAll(
      [{ type: "annotate_faces", source: srcRel }],
      {
        api: mockApi,
        botId: 1,
        chatId: -1005,
        isGroupChat: true,
        userId: 6155469621,
        username: "huynhnv135",
        displayName: "Huynh",
        role: "owner",
        cachedImagePath: srcRel,
        cachedDetectedFaces: [
          {
            bbox: { x1: 60, y1: 80, x2: 140, y2: 170 },
            score: 0.95,
            landmarks: [
              { x: 80, y: 100 },
              { x: 120, y: 100 },
              { x: 100, y: 125 },
              { x: 85, y: 145 },
              { x: 115, y: 145 },
            ],
            embedding: vecNhat,
          },
        ],
      },
    );
    expect(mockFaceEngine.extractFaces).not.toHaveBeenCalled();
    expect(publishPhoto).toHaveBeenCalledTimes(1);

    faceStore.close();
  }, 15_000);
});
