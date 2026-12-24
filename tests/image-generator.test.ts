import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildRealisticPhotoPrompt,
  extractAgyImagePath,
  ImageGeneratorService,
} from "../src/ai/image-generator.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";

describe("PollinationsImageGenerator", () => {
  let tmpDir: string;
  let sandbox: SandboxFs;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-img-"));
    sandbox = new SandboxFs(tmpDir);
    await sandbox.ensureRoot();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("enhances photo prompts with candid camera cues and strips glossy AI buzzwords", () => {
    const enhanced = buildRealisticPhotoPrompt(
      "Vietnamese woman at a Hanoi street cafe, 8k, masterpiece, flawless skin",
      "photo",
    );
    expect(enhanced).not.toMatch(/\b(8k|masterpiece|flawless skin)\b/i);
    expect(enhanced).toContain("editorial photograph");
    expect(enhanced).toContain("realistic skin texture");

    // Stylized anime requests should NOT get real-camera modifiers appended
    const anime = buildRealisticPhotoPrompt("anime girl drinking tea", "photo");
    expect(anime).toBe("anime girl drinking tea");

    // Raw mode preserves prompt without camera suffix
    const raw = buildRealisticPhotoPrompt("portrait of a barista", "raw");
    expect(raw).toBe("portrait of a barista");
  });

  it("downloads a generated JPEG image with enhance=false and saves under generated/", async () => {
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(fakeJpeg, {
        status: 200,
        headers: { "Content-Type": "image/jpeg" },
      }),
    );

    const gen = new ImageGeneratorService(sandbox, { provider: "pollinations" });
    const res = await gen.generateAndSave({ prompt: "street coffee shop in Hanoi" });

    expect(fetchMock).toHaveBeenCalledOnce();
    const calledUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(calledUrl).toContain("enhance=false");
    expect(calledUrl).toContain("width=832&height=1088");
    expect(res.provider).toBe("pollinations");
    expect(res.relativePath).toMatch(/^generated\/img-\d{14}-[a-f0-9]{6}\.jpg$/);
    expect(res.bytes).toBe(fakeJpeg.byteLength);
    expect(await sandbox.exists(res.relativePath)).toBe(true);
  });

  it("retains requested text and does not cut the end of a long scene to add camera instructions", async () => {
    const prompt = "A busy station. ".repeat(48) + "Sign reads 12:54.";
    expect(buildRealisticPhotoPrompt(prompt)).not.toMatch(/no text/i);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1]), {
      headers: { "Content-Type": "image/jpeg" },
    }));
    const gen = new ImageGeneratorService(sandbox, { provider: "pollinations" });
    const result = await gen.generateAndSave({ prompt });
    const sent = decodeURIComponent(new URL(String(fetchMock.mock.calls[0]![0])).pathname.split("/prompt/")[1]!);
    expect(sent).toEqual(prompt);
    expect(result.finalPrompt).toEqual(sent);
  });

  it("keeps rejected results out of the media store, and forwards the original human request for review", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([42]), {
      headers: { "Content-Type": "image/jpeg" },
    }));
    const review = vi.fn(async () => { throw new Error("wrong scene"); });
    const gen = new ImageGeneratorService(sandbox, { provider: "pollinations", review });
    const request = { current: "Vẽ lại lúc hoàng hôn", reply: "Hải đăng giữa biển" };
    await expect(gen.generateAndSave({ prompt: "A sunset", request })).rejects.toThrow("wrong scene");
    expect(review).toHaveBeenCalledWith(Buffer.from([42]), request);
    expect(await sandbox.exists("generated")).toBe(false);
    expect(gen.getOperationCapabilities()[0]).toMatchObject({ status: "unknown", evidence: "unverified_result" });
  });

  it("generates realistic portrait via OpenAI gpt-image-1 and decodes b64_json into sandbox", async () => {
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x11, 0x22]);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ data: [{ b64_json: fakeJpeg.toString("base64") }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const gen = new ImageGeneratorService(sandbox, {
      provider: "openai",
      openaiBaseUrl: "https://proxy.example.com/v1/",
      openaiApiKey: "sk-test-123",
      openaiModel: "gpt-image-1",
      openaiQuality: "medium",
    });

    const res = await gen.generateAndSave({ prompt: "editorial beach fashion portrait" });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://proxy.example.com/v1/images/generations");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer sk-test-123");
    expect(String(init?.body)).toContain('"model":"gpt-image-1"');
    expect(String(init?.body)).toContain('"size":"1024x1536"');
    expect(res.provider).toBe("openai");
    expect(res.bytes).toBe(fakeJpeg.byteLength);
    expect(await sandbox.exists(res.relativePath)).toBe(true);
  });

  it("rejects non-image responses safely", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html>rate limited</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
    );

    const gen = new ImageGeneratorService(sandbox, { provider: "pollinations" });
    await expect(gen.generateAndSave({ prompt: "mountain sunrise" })).rejects.toThrow(/hợp lệ/);
  });

  it("extracts Windows/POSIX image paths and copies Antigravity built-in image safely into sandbox", async () => {
    const brainRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-agy-brain-"));
    try {
      const convDir = path.join(brainRoot, "conv-123");
      await fs.mkdir(convDir, { recursive: true });
      const generatedFile = path.join(convDir, "beach_editorial_123.jpg");
      const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xaa, 0xbb]);
      await fs.writeFile(generatedFile, fakeJpeg);

      expect(extractAgyImagePath(`Saved to:\n${generatedFile}\nDone.`)).toBe(generatedFile);

      const gen = new ImageGeneratorService(sandbox, {
        provider: "agy",
        agyBrainRootDir: brainRoot,
        agyRunner: {
          generate: vi.fn(async () => ({ text: `Generated:\n${generatedFile}` })),
        },
      });

      const res = await gen.generateAndSave({ prompt: "beach editorial portrait" });
      expect(res.provider).toBe("agy");
      expect(res.bytes).toBe(fakeJpeg.byteLength);
      expect(await sandbox.exists(res.relativePath)).toBe(true);

      // Must reject paths outside antigravity-cli/brain
      const outsidePath = path.join(os.tmpdir(), "outside.jpg");
      await fs.writeFile(outsidePath, fakeJpeg);
      const escapeGen = new ImageGeneratorService(sandbox, {
        provider: "agy",
        agyBrainRootDir: brainRoot,
        agyRunner: {
          generate: vi.fn(async () => ({ text: outsidePath })),
        },
      });
      await expect(escapeGen.generateAndSave({ prompt: "test" })).rejects.toThrow(/antigravity-cli\/brain/);
      await fs.rm(outsidePath, { force: true });

      // Image-to-image editAndSave test
      await sandbox.writeBinaryFile("uploads/ref-user.jpg", fakeJpeg);
      const editedFile = path.join(convDir, "edited_hulk_456.jpg");
      await fs.writeFile(editedFile, fakeJpeg);

      const editRunner = vi.fn(async () => ({ text: `Done:\n${editedFile}` }));
      const editGen = new ImageGeneratorService(sandbox, {
        provider: "agy",
        agyBrainRootDir: brainRoot,
        agyRunner: { generate: editRunner },
      });

      const editRes = await editGen.editAndSave({
        sourceRelativePath: "uploads/ref-user.jpg",
        prompt: "Transform into comic superhero Hulk style",
      });
      expect(editRunner).toHaveBeenCalledOnce();
      expect(editRes.provider).toBe("agy");
      expect(await sandbox.exists(editRes.relativePath)).toBe(true);

      // Transient HTTP 503 UNAVAILABLE automatically retries and recovers cleanly
      let calls = 0;
      const flakyRunner = vi.fn(async () => {
        calls += 1;
        if (calls < 2) {
          return { text: "HTTP 503 UNAVAILABLE: No capacity available for model gemini-nano-banana-3" };
        }
        return { text: `Saved: ${editedFile}` };
      });
      const retryGen = new ImageGeneratorService(sandbox, {
        provider: "agy",
        agyBrainRootDir: brainRoot,
        agyRetryDelaysMs: [0, 0],
        agyRunner: { generate: flakyRunner },
      });
      const recovered = await retryGen.editAndSave({
        sourceRelativePath: "uploads/ref-user.jpg",
        prompt: "Change shirt to white tank top",
      });
      expect(flakyRunner).toHaveBeenCalledTimes(2);
      expect(recovered.provider).toBe("agy");

      // Subagent UUID mismatch quirk: model reports brain/<wrong-uuid>/<exact-file.jpg>
      // while actual file is saved in brain/<parent-uuid>/<exact-file.jpg> -> auto-resolved safely!
      const wrongUuidPath = path.join(brainRoot, "wrong-subagent-uuid", path.basename(editedFile));
      const mismatchGen = new ImageGeneratorService(sandbox, {
        provider: "agy",
        agyBrainRootDir: brainRoot,
        agyRunner: { generate: async () => ({ text: wrongUuidPath }) },
      });
      const resolvedMismatch = await mismatchGen.editAndSave({
        sourceRelativePath: "uploads/ref-user.jpg",
        prompt: "6-pack abs holding broom",
      });
      expect(resolvedMismatch.provider).toBe("agy");
      expect(await sandbox.exists(resolvedMismatch.relativePath)).toBe(true);
    } finally {
      await fs.rm(brainRoot, { recursive: true, force: true });
    }
  });
});
