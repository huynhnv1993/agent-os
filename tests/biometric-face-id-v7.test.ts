import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ARCFACE_REF_LANDMARKS_112,
  estimateInverseSimilarityTransform2D,
  l2Normalize,
} from "../src/ai/local-face-id.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GlobalFaceStore } from "../src/storage/face-store.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import {
  detectDisparagingCaption,
  FaceConsentManager,
  formatFaceContextForPrompt,
} from "../src/telegram/face-consent.js";

const tempDirs: string[] = [];

async function makeTempSandbox(): Promise<{ dir: string; sandbox: SandboxFs }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-face-v7-"));
  tempDirs.push(dir);
  const sandbox = new SandboxFs(dir);
  await sandbox.ensureRoot();
  return { dir, sandbox };
}

function makeBasisVec(dimIdx: number, jitter = 0): Float32Array {
  const v = new Float32Array(512);
  v[dimIdx] = 1;
  if (jitter !== 0) {
    v[(dimIdx + 1) % 512] = jitter;
  }
  return l2Normalize(v);
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("v7 Biometric Engine — Umeyama 5-point Alignment & GlobalFaceStore", () => {
  it("recovers exact 2D similarity transform (scale + rotation + translation) from 5 landmarks", () => {
    const scale = 2.0;
    const angle = Math.PI / 6; // 30 deg
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const tx = 140;
    const ty = 85;

    const srcPts = ARCFACE_REF_LANDMARKS_112.map((p) => ({
      x: scale * (cos * p.x - sin * p.y) + tx,
      y: scale * (sin * p.x + cos * p.y) + ty,
    }));

    const tf = estimateInverseSimilarityTransform2D(srcPts, ARCFACE_REF_LANDMARKS_112);
    for (let i = 0; i < ARCFACE_REF_LANDMARKS_112.length; i += 1) {
      const d = ARCFACE_REF_LANDMARKS_112[i]!;
      const predX = tf.invA * d.x - tf.invB * d.y + tf.invTx;
      const predY = tf.invB * d.x + tf.invA * d.y + tf.invTy;
      expect(Math.abs(predX - srcPts[i]!.x)).toBeLessThan(1e-3);
      expect(Math.abs(predY - srcPts[i]!.y)).toBeLessThan(1e-3);
    }
  });

  it("enforces multi-template cap (5/user), blocks cross-user spoofing, identifies multi-face group photos, and clears cleanly", async () => {
    const { sandbox } = await makeTempSandbox();
    const store = new GlobalFaceStore(sandbox);
    try {
      expect(store.hasAnyTemplates()).toBe(false);

      // Register 6 slightly varied samples for User A (allowDuplicateAngle to verify 5-slot FIFO cap)
      for (let i = 0; i < 6; i += 1) {
        const res = store.registerTemplate({
          userId: 6155,
          username: "huynhnv135",
          displayName: "Huynh",
          embedding: makeBasisVec(0, i * 0.02),
          registeredById: 6155,
          registeredByName: "@huynhnv135",
          allowDuplicateAngle: true,
        });
        expect(res.status).toBe("registered");
      }
      expect(store.hasAnyTemplates()).toBe(true);
      expect(store.listRegisteredMembers()[0]?.sampleCount).toBe(5);

      // Anti-spoofing: User B trying to enroll User A's face must be blocked!
      const spoof = store.registerTemplate({
        userId: 9999,
        username: "troll",
        displayName: "Troll",
        embedding: makeBasisVec(0, 0.01),
        registeredById: 9999,
        registeredByName: "@troll",
      });
      expect(spoof.status).toBe("collision_blocked");
      expect(spoof.collidingMember?.userId).toBe(6155);

      // Register distinct User B
      const regB = store.registerTemplate({
        userId: 5405,
        username: "tuannmtt",
        displayName: "A Tuấn",
        embedding: makeBasisVec(10),
        registeredById: 5405,
        registeredByName: "@tuannmtt",
      });
      expect(regB.status).toBe("registered");

      // Group photo containing User A + User B + Stranger
      const matches = store.identifyFaces([
        { bbox: { x1: 0, y1: 0, x2: 100, y2: 100 }, embedding: makeBasisVec(0, 0.03) },
        { bbox: { x1: 120, y1: 0, x2: 220, y2: 100 }, embedding: makeBasisVec(10, 0.02) },
        { bbox: { x1: 250, y1: 0, x2: 350, y2: 100 }, embedding: makeBasisVec(200) },
      ]);
      expect(matches.map((m) => m.userId).sort()).toEqual([5405, 6155]);

      // Clear User A
      expect(store.clearUserFaces(6155)).toBe(5);
      expect(store.listRegisteredMembers().map((m) => m.userId)).toEqual([5405]);
    } finally {
      store.close();
    }
  });
});

describe("v7 Consent Gate & Soft Reputation Shield", () => {
  it("enforces pictured-member + Bot Owner approval authority, multi-face consensus, and cleanup on deny/expire", async () => {
    const ownerId = 6155469621;
    const manager = new FaceConsentManager(new Set([ownerId]));
    const box = { x1: 0, y1: 0, x2: 100, y2: 100 };

    // Case 1: Multi-face photo (User X + User Y) -> Stranger rejected, X approves partially, Y completes
    let executed = 0;
    const req1 = manager.createPendingRequest({
      chatId: -1001,
      requesterUserId: 300,
      requesterName: "@nhatnl",
      actionKind: "edit",
      requestSummary: "chế thành siêu nhân",
      matchedOthers: [
        { userId: 100, username: "tuan", displayName: "A Tuấn", similarity: 0.72, confidence: "high", bbox: box },
        { userId: 200, username: "cong", displayName: "A Công", similarity: 0.68, confidence: "high", bbox: box },
      ],
      onApproved: async () => {
        executed += 1;
      },
    });

    const unauth = await manager.decide(req1.consent.id, "ok", { userId: 999, displayName: "@stranger" });
    expect(unauth.status).toBe("unauthorized");
    expect(executed).toBe(0);

    const part = await manager.decide(req1.consent.id, "ok", { userId: 100, displayName: "@tuan" });
    expect(part.status).toBe("approved_partial");
    expect(executed).toBe(0);

    const done = await manager.decide(req1.consent.id, "ok", { userId: 200, displayName: "@cong" });
    expect(done.status).toBe("approved_complete");
    await new Promise((r) => setTimeout(r, 20));
    expect(executed).toBe(1);

    // Case 2: Bot Owner approves a multi-face photo immediately in 1 click!
    let ownerExecuted = 0;
    const req2 = manager.createPendingRequest({
      chatId: -1001,
      requesterUserId: 300,
      requesterName: "@nhatnl",
      actionKind: "savememe",
      requestSummary: "tags: vui",
      matchedOthers: [
        { userId: 100, username: "tuan", displayName: "A Tuấn", similarity: 0.72, confidence: "high", bbox: box },
        { userId: 200, username: "cong", displayName: "A Công", similarity: 0.68, confidence: "high", bbox: box },
      ],
      onApproved: async () => {
        ownerExecuted += 1;
      },
    });
    const ownerOk = await manager.decide(req2.consent.id, "ok", { userId: ownerId, displayName: "@huynhnv135" });
    expect(ownerOk.status).toBe("approved_complete");
    await new Promise((r) => setTimeout(r, 20));
    expect(ownerExecuted).toBe(1);

    // Case 3: Deny invokes onCleanup and cancels execution
    let cleaned = 0;
    const req3 = manager.createPendingRequest({
      chatId: -1001,
      requesterUserId: 300,
      requesterName: "@nhatnl",
      actionKind: "ai_edit",
      requestSummary: "chế ảnh",
      matchedOthers: [
        { userId: 100, username: "tuan", displayName: "A Tuấn", similarity: 0.72, confidence: "high", bbox: box },
      ],
      onApproved: async () => {
        throw new Error("should not execute");
      },
      onCleanup: async () => {
        cleaned += 1;
      },
    });
    const denied = await manager.decide(req3.consent.id, "no", { userId: 100, displayName: "@tuan" });
    expect(denied.status).toBe("denied");
    expect(cleaned).toBe(1);
  });

  it("detects disparaging captions, builds gentle tattle with cooldown, and persists faceGuardMode='full' by default", async () => {
    expect(detectDisparagingCaption("nhìn mặt này xấu vãi dìm hàng quá")).toBe(true);
    expect(detectDisparagingCaption("hôm nay anh em đi ăn trưa vui quá")).toBe(false);

    const box = { x1: 0, y1: 0, x2: 100, y2: 100 };
    const matched = [
      { userId: 6155, username: "huynhnv135", displayName: "Huynh", similarity: 0.75, confidence: "high" as const, bbox: box },
    ];
    const notice = formatFaceContextForPrompt(matched, 4043, "@nhatnl", "full");
    expect(notice).toContain("@huynhnv135");
    expect(notice).toContain("BẢO VỆ NHẸ NHÀNG");

    const manager = new FaceConsentManager(new Set([6155]));
    const t0 = 1_700_000_000_000;
    const msg1 = manager.buildGentleTattleIfAllowed(-1001, "@nhatnl", matched, t0);
    expect(msg1).toContain("@huynhnv135");
    // Cooldown suppresses duplicate tattle within 60s
    expect(manager.buildGentleTattleIfAllowed(-1001, "@nhatnl", matched, t0 + 10_000)).toBeNull();
    // Allowed again after 60s
    expect(manager.buildGentleTattleIfAllowed(-1001, "@nhatnl", matched, t0 + 65_000)).toContain("@huynhnv135");

    const { sandbox } = await makeTempSandbox();
    const ks = new KnowledgeStore(sandbox);
    await ks.init();
    expect(await ks.getGroupFaceGuardMode(-1001)).toBe("full");
    await ks.setGroupFaceGuardMode(-1001, "edits", "@huynhnv135");
    await ks.setGroupChatMode(-1001, "social", "@huynhnv135");
    expect(await new KnowledgeStore(sandbox).getGroupFaceGuardMode(-1001)).toBe("edits");
  });
});
