import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ImageGenProviderName } from "../config/env.js";
import { safeExternalFetch } from "../security/safe-fetch.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { AgyBridgeClient } from "./agy-bridge-client.js";
import type { ImageRequest } from "./image-review.js";
import { OperationCapabilityTracker, OperationHttpError, type OperationCapability } from "./operation-capability.js";

export type ImageStyleMode = "photo" | "raw";

export interface GenerateImageOptions {
  prompt: string;
  request?: ImageRequest | undefined;
  style?: ImageStyleMode | undefined;
  width?: number | undefined;
  height?: number | undefined;
  model?: string | undefined;
  timeoutMs?: number | undefined;
}

export interface EditImageOptions {
  sourceRelativePath: string;
  prompt: string;
}

export interface GeneratedImageResult {
  relativePath: string;
  bytes: number;
  mimeType: string;
  provider: ImageGenProviderName;
  durationMs: number;
  finalPrompt: string;
}

export interface AgyPromptRunner {
  generate(prompt: string, options?: { sessionKey?: string }): Promise<{ text: string }>;
}

export interface ImageGeneratorConfig {
  provider: ImageGenProviderName;
  review?: (buffer: Buffer, request: ImageRequest) => Promise<void>;
  agyRunner?: AgyPromptRunner | undefined;
  agyBridgeClient?: AgyBridgeClient | undefined;
  agyBrainRootDir?: string | undefined;
  agyRetryDelaysMs?: number[] | undefined;
  openaiBaseUrl?: string | undefined;
  openaiApiKey?: string | undefined;
  openaiModel?: string | undefined;
  openaiQuality?: "low" | "medium" | "high" | undefined;
}

const DEFAULT_PHOTO_WIDTH = 832;
const DEFAULT_PHOTO_HEIGHT = 1088;
const DEFAULT_RAW_SIZE = 1024;
const DEFAULT_POLLINATIONS_MODEL = "flux";
const DEFAULT_OPENAI_MODEL = "gpt-image-1";
const DEFAULT_POLLINATIONS_TIMEOUT_MS = 45_000;
const DEFAULT_OPENAI_TIMEOUT_MS = 90_000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const ALLOWED_IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

const STYLIZED_ART_PATTERN =
  /\b(anime|manga|cartoon|chibi|pixel\s*art|3d\s*render|cgi|watercolor|oil\s*painting|sketch|vector|logo|icon|cyberpunk\s*art|illustration|tranh\s*ve|hoat\s*hinh|truyen\s*tranh)\b/i;

const REAL_CAMERA_SUFFIX =
  "candid unedited editorial photograph, realistic skin texture where applicable, true-to-life colors, no watermark";

function extFromContentType(contentType: string): string {
  const lower = contentType.toLowerCase();
  if (lower.includes("png")) return ".png";
  if (lower.includes("webp")) return ".webp";
  return ".jpg";
}

function mimeFromExt(ext: string): string {
  const lower = ext.toLowerCase();
  if (lower === ".png") return "image/png";
  if (lower === ".webp") return "image/webp";
  return "image/jpeg";
}

function isInsideDir(rootDir: string, targetPath: string): boolean {
  const normRoot =
    process.platform === "win32" ? path.resolve(rootDir).toLowerCase() : path.resolve(rootDir);
  const normTarget =
    process.platform === "win32" ? path.resolve(targetPath).toLowerCase() : path.resolve(targetPath);
  const rel = path.relative(normRoot, normTarget);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Extracts an image file path returned by Antigravity CLI's built-in `image-generator` subagent.
 */
export function extractAgyImagePath(text: string): string | null {
  // Match Windows absolute path (e.g. C:\Users\...\file.jpg) or POSIX path (/.../file.png)
  const winMatch = text.match(/[A-Za-z]:\\[^\r\n"'`*<>|]+?\.(?:jpg|jpeg|png|webp)\b/i);
  if (winMatch?.[0]) {
    return winMatch[0].trim();
  }
  const posixMatch = text.match(/\/[^\r\n"'`*<>|\s]+?\.(?:jpg|jpeg|png|webp)\b/i);
  if (posixMatch?.[0]) {
    return posixMatch[0].trim();
  }
  return null;
}

/**
 * Strips glossy AI-buzzwords and adds natural candid editorial photography cues so
 * generated portraits/scenes look like authentic real-camera photographs.
 */
export function buildRealisticPhotoPrompt(rawPrompt: string, style: ImageStyleMode = "photo"): string {
  const cleaned = rawPrompt
    .trim()
    .replace(
      /\b(8k|4k|uhd|masterpiece|best quality|hyperrealistic|ultra[- ]?detailed|unreal engine|octane render|flawless skin|perfect face)\b/gi,
      "",
    )
    .replace(/\s{2,}/g, " ")
    .replace(/,\s*,+/g, ",")
    .trim();

  if (style === "raw" || STYLIZED_ART_PATTERN.test(cleaned)) {
    return cleaned;
  }

  return `${cleaned}, ${REAL_CAMERA_SUFFIX}`;
}

export class ImageGeneratorService {
  private readonly sandbox: SandboxFs;
  private readonly config: ImageGeneratorConfig;
  private readonly capabilityTracker = new OperationCapabilityTracker();
  private readonly configuredAt = new Date().toISOString();

  constructor(sandbox: SandboxFs, config: ImageGeneratorConfig = { provider: "pollinations" }) {
    this.sandbox = sandbox;
    this.config = { ...config };
  }

  public get providerName(): ImageGenProviderName {
    return this.config.provider;
  }

  public get modelName(): string {
    if (this.config.provider === "agy") return "antigravity/image-generator";
    if (this.config.provider === "agy-bridge") return "antigravity-bridge/image-generator";
    if (this.config.provider === "openai") return this.config.openaiModel ?? DEFAULT_OPENAI_MODEL;
    return DEFAULT_POLLINATIONS_MODEL;
  }

  public async generateAndSave(options: GenerateImageOptions): Promise<GeneratedImageResult> {
    if (!options.prompt.trim()) throw new Error("Thiếu mô tả ảnh để vẽ.");
    // A caller-specified different model must not attest readiness of the configured model.
    if (options.model && options.model !== this.modelName) return this.generateWithProvider(options);
    return this.capabilityTracker.observe("generate_photo", () => this.generateWithProvider(options));
  }

  public getOperationCapabilities(): OperationCapability[] {
    return (["generate_photo", "edit_photo"] as const).map(operation => {
      const unsupported = operation === "edit_photo" && !["agy", "agy-bridge"].includes(this.config.provider);
      const unconfigured = (this.config.provider === "agy" && !this.config.agyRunner)
        || (this.config.provider === "agy-bridge" && !this.config.agyBridgeClient)
        || (this.config.provider === "openai" && !this.config.openaiApiKey?.trim());
      if (unsupported || unconfigured) return {
        operation, status: unsupported ? "unsupported" : "unconfigured", checkedAt: this.configuredAt, expiresAt: null,
        evidence: unsupported ? "adapter_unsupported" : "configuration_missing",
      };
      return this.capabilityTracker.snapshot(operation);
    });
  }

  private async generateWithProvider(options: GenerateImageOptions): Promise<GeneratedImageResult> {
    const rawPrompt = options.prompt.trim();
    if (!rawPrompt) {
      throw new Error("Thiếu mô tả ảnh để vẽ.");
    }

    const style: ImageStyleMode = options.style ?? "photo";
    const enhanced = buildRealisticPhotoPrompt(rawPrompt, style);
    const finalPrompt = this.config.provider === "pollinations" && enhanced.length > 800
      ? buildRealisticPhotoPrompt(rawPrompt, "raw") : enhanced;
    const request = options.request ?? { current: rawPrompt };
    const isPhoto = style === "photo" && !STYLIZED_ART_PATTERN.test(rawPrompt);

    if (this.config.provider === "agy") {
      return this.generateViaAgyBuiltIn(finalPrompt, request);
    }

    if (this.config.provider === "agy-bridge") {
      if (!this.config.agyBridgeClient) {
        throw new Error("IMAGE_GEN_PROVIDER=agy-bridge yêu cầu cấu hình AGY_BRIDGE_URL.");
      }
      const res = await this.config.agyBridgeClient.generateImage(rawPrompt, style);
      return this.saveBuffer(res.buffer, res.mimeType, "agy-bridge", res.durationMs, finalPrompt, request);
    }

    if (this.config.provider === "openai") {
      return this.generateViaOpenAi(finalPrompt, isPhoto, options);
    }

    if (this.config.provider === "pollinations") {
      return this.generateViaPollinations(finalPrompt, isPhoto, options);
    }

    return this.generateViaPollinations(finalPrompt, isPhoto, options);
  }

  private isSafetyPolicyBlock(text: string): boolean {
    return /(?:no image generated|image failed to generate|safety|blocked|chặn các yêu cầu|không thể tạo ảnh.*(?:bikini|đồ bơi|nhạy cảm)|policy)/i.test(
      text,
    );
  }

  private isTransientCapacityError(text: string): boolean {
    return /(?:503|UNAVAILABLE|No capacity|overloaded|quá tải|429|RESOURCE_EXHAUSTED|temporarily unavailable)/i.test(
      text,
    );
  }

  /**
   * Resolves the real image file inside `antigravity-cli/brain/`.
   * Handles the Antigravity CLI quirk where the model occasionally reports the subagent UUID
   * folder instead of the parent session UUID folder while keeping the exact filename.
   */
  private async resolveBrainImageFile(
    realBrainRoot: string,
    extractedPath: string,
    startedAtMs: number,
  ): Promise<{ realImgPath: string; ext: string }> {
    // 1. Direct path check
    try {
      const realDirect = await fs.realpath(extractedPath);
      if (isInsideDir(realBrainRoot, realDirect)) {
        const ext = path.extname(realDirect).toLowerCase();
        if (ALLOWED_IMAGE_EXTS.has(ext)) {
          return { realImgPath: realDirect, ext };
        }
      }
    } catch {
      // Fall through to brain directory lookup when ENOENT
    }

    const expectedBase = path.basename(extractedPath).toLowerCase();
    const entries = await fs.readdir(realBrainRoot, { withFileTypes: true }).catch(() => []);

    // 2. Exact basename match inside any top-level session UUID folder under brain/
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const candidate = path.join(realBrainRoot, entry.name, path.basename(extractedPath));
      try {
        const realCandidate = await fs.realpath(candidate);
        if (isInsideDir(realBrainRoot, realCandidate)) {
          const ext = path.extname(realCandidate).toLowerCase();
          if (ALLOWED_IMAGE_EXTS.has(ext)) {
            return { realImgPath: realCandidate, ext };
          }
        }
      } catch {
        // Not in this session folder
      }
    }

    // 3. Newest top-level generated image created during this call inside brain/<uuid>/
    let newest: { realImgPath: string; ext: string; mtimeMs: number } | null = null;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const sessionDir = path.join(realBrainRoot, entry.name);
      const files = await fs.readdir(sessionDir, { withFileTypes: true }).catch(() => []);
      for (const f of files) {
        if (!f.isFile() || f.name.startsWith(".")) continue;
        const ext = path.extname(f.name).toLowerCase();
        if (!ALLOWED_IMAGE_EXTS.has(ext)) continue;
        const full = path.join(sessionDir, f.name);
        try {
          const stat = await fs.stat(full);
          if (f.name.toLowerCase() === expectedBase || stat.mtimeMs >= startedAtMs - 2_000) {
            const realCandidate = await fs.realpath(full);
            if (isInsideDir(realBrainRoot, realCandidate)) {
              if (!newest || stat.mtimeMs > newest.mtimeMs) {
                newest = { realImgPath: realCandidate, ext, mtimeMs: stat.mtimeMs };
              }
            }
          }
        } catch {
          // Ignore unreadable files
        }
      }
    }

    if (newest) {
      return { realImgPath: newest.realImgPath, ext: newest.ext };
    }

    throw new Error(
      `Không tìm thấy file ảnh đầu ra trong Antigravity brain (${path.basename(extractedPath)}).`,
    );
  }

  private async runAgyImageSubagent(
    runner: AgyPromptRunner,
    sessionKey: string,
    instruction: string,
    originalPrompt: string,
    modeLabel: "vẽ ảnh" | "chỉnh sửa ảnh",
    request?: ImageRequest,
  ): Promise<GeneratedImageResult> {
    const start = Date.now();
    const retryDelays = this.config.agyRetryDelaysMs ?? [2500, 5000];
    const maxAttempts = retryDelays.length + 1;

    let lastText = "";
    let sawCapacityError = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let responseText = "";
      try {
        const res = await runner.generate(instruction, { sessionKey });
        responseText = res.text;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastText = msg;
        if (this.isTransientCapacityError(msg)) {
          sawCapacityError = true;
          if (attempt < maxAttempts) {
            const waitMs = retryDelays[attempt - 1] ?? 2500;
            if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
        }
        throw err;
      }

      lastText = responseText;
      const extractedPath = extractAgyImagePath(responseText);
      if (extractedPath) {
        const ext = path.extname(extractedPath).toLowerCase();
        if (!ALLOWED_IMAGE_EXTS.has(ext)) {
          throw new Error(`Định dạng ảnh từ image-generator không hợp lệ (${ext}).`);
        }

        const allowedBrainRoot =
          this.config.agyBrainRootDir ?? path.join(os.homedir(), ".gemini", "antigravity-cli", "brain");
        const realBrainRoot = await fs.realpath(allowedBrainRoot);

        // Enforce strict brain-root boundary before any fallback lookup when extracted path exists outside brain
        const normalizedExtracted = path.resolve(extractedPath);
        if (!isInsideDir(realBrainRoot, normalizedExtracted)) {
          throw new Error(
            "Từ chối đọc ảnh ngoài thư mục artifact chính thức của Antigravity CLI (antigravity-cli/brain).",
          );
        }

        const resolved = await this.resolveBrainImageFile(realBrainRoot, extractedPath, start);
        const buffer = await fs.readFile(resolved.realImgPath);
        return this.saveBuffer(buffer, mimeFromExt(resolved.ext), "agy", Date.now() - start, originalPrompt, request);
      }

      if (this.isTransientCapacityError(responseText)) {
        sawCapacityError = true;
        if (attempt < maxAttempts) {
          const waitMs = retryDelays[attempt - 1] ?? 2500;
          if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
      }
      break;
    }

    if (sawCapacityError) {
      throw new Error(
        `Server ${modeLabel} của Antigravity đang tạm quá tải (HTTP 503) sau ${maxAttempts} lần thử tự động. Anh thử lại sau 15–30 giây nhé!`,
      );
    }

    if (this.isSafetyPolicyBlock(lastText)) {
      throw new Error(
        `Hệ thống tạo ảnh không hỗ trợ yêu cầu này (ví dụ ghép mặt người thật vào đồ bơi/trang phục nhạy cảm). Hãy thử lại với trang phục thường ngày kín đáo như váy mùa hè, áo sơ mi đi biển hoặc phong cách dạo phố nhé!`,
      );
    }

    console.warn(`[ImageGenerator] ${modeLabel} did not return image path:`, lastText.slice(0, 260));
    throw new Error(
      `Hệ thống ${modeLabel} không trả về ảnh đầu ra hợp lệ. Vui lòng thử lại hoặc điều chỉnh mô tả ảnh!`,
    );
  }

  /**
   * Image-to-image editing using Antigravity's built-in `image-generator` subagent
   * with a validated reference image strictly inside SANDBOX_ROOT.
   */
  public async editAndSave(options: EditImageOptions): Promise<GeneratedImageResult> {
    const prompt = options.prompt.trim();
    if (!prompt) {
      throw new Error("Thiếu yêu cầu chỉnh sửa ảnh.");
    }

    if (this.config.provider === "agy-bridge") {
      if (!this.config.agyBridgeClient) {
        throw new Error("IMAGE_GEN_PROVIDER=agy-bridge yêu cầu cấu hình AGY_BRIDGE_URL.");
      }
      const refImage = await this.sandbox.resolveReadableImage(options.sourceRelativePath);
      const srcBuf = await fs.readFile(refImage.absolutePath);
      const ext = path.extname(refImage.absolutePath) || ".jpg";
      const client = this.config.agyBridgeClient;
      return this.capabilityTracker.observe("edit_photo", async () => {
        const res = await client.editImage(srcBuf, ext, prompt);
        return this.saveBuffer(res.buffer, res.mimeType, "agy-bridge", res.durationMs, prompt);
      });
    }

    if (this.config.provider !== "agy" || !this.config.agyRunner) {
      throw new Error(
        "Tính năng chỉnh sửa ảnh từ ảnh có sẵn (image-to-image) yêu cầu IMAGE_GEN_PROVIDER=agy hoặc agy-bridge.",
      );
    }

    const refImage = await this.sandbox.resolveReadableImage(options.sourceRelativePath);

    const agyInstruction = [
      "Invoke your built-in `image-generator` subagent in image-editing mode to EDIT the reference image at the exact path below.",
      "Preserve the person's identity, composition, and natural realism unless the edit instructions say otherwise.",
      "Do NOT write code, do NOT edit project files, do NOT run shell commands.",
      "Once the image-generator subagent finishes, reply ONLY with the exact absolute file path of the saved edited image file.",
      "",
      `Reference image path: ${refImage.absolutePath}`,
      `Edit instructions: ${prompt}`,
    ].join("\n");

    const runner = this.config.agyRunner;
    return this.capabilityTracker.observe("edit_photo", () => this.runAgyImageSubagent(
      runner,
      "internal:image-edit",
      agyInstruction,
      prompt,
      "chỉnh sửa ảnh",
    ));
  }

  /**
   * Uses the user's currently logged-in Antigravity CLI (`agy`) built-in `image-generator`
   * subagent — zero extra API keys or accounts required!
   * Strictly validates that the returned image path resides inside `antigravity-cli/brain/`
   * before copying it into the bot's sandbox `generated/` folder.
   */
  private async generateViaAgyBuiltIn(finalPrompt: string, request: ImageRequest): Promise<GeneratedImageResult> {
    const runner = this.config.agyRunner;
    if (!runner) {
      throw new Error("IMAGE_GEN_PROVIDER=agy yêu cầu AI_CLI_PROVIDER=agy (Antigravity CLI).");
    }

    const agyInstruction = [
      "Invoke your built-in `image-generator` subagent to generate ONE high-resolution image matching the brief below.",
      "Do NOT write code, do NOT edit project files, do NOT run shell commands.",
      "Once the image-generator subagent finishes, reply ONLY with the exact absolute file path of the saved image file.",
      "",
      `Image brief: ${finalPrompt}`,
    ].join("\n");

    return this.runAgyImageSubagent(
      runner,
      "internal:image-gen",
      agyInstruction,
      finalPrompt,
      "vẽ ảnh",
      request,
    );
  }

  private async generateViaOpenAi(
    finalPrompt: string,
    isPhoto: boolean,
    options: GenerateImageOptions,
  ): Promise<GeneratedImageResult> {
    const apiKey = this.config.openaiApiKey;
    if (!apiKey) {
      throw new Error("Thiếu OPENAI_API_KEY khi dùng IMAGE_GEN_PROVIDER=openai.");
    }

    const start = Date.now();
    const model = options.model ?? this.config.openaiModel ?? DEFAULT_OPENAI_MODEL;
    const quality = this.config.openaiQuality ?? "medium";
    const size = isPhoto ? "1024x1536" : "1024x1024";
    const timeoutMs = options.timeoutMs ?? DEFAULT_OPENAI_TIMEOUT_MS;

    const baseUrl = (this.config.openaiBaseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    const response = await fetch(`${baseUrl}/images/generations`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        prompt: finalPrompt.slice(0, 3500),
        size,
        quality,
        output_format: "jpeg",
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      let detail = errText.slice(0, 400);
      try {
        const parsed = JSON.parse(errText) as { error?: { message?: string } };
        if (parsed.error?.message) detail = parsed.error.message;
      } catch {
        // Keep raw snippet
      }
      throw new OperationHttpError(response.status, `OpenAI Images API lỗi HTTP ${response.status}: ${detail}`);
    }

    const json = (await response.json()) as {
      data?: Array<{ b64_json?: string; url?: string }>;
    };
    const item = json.data?.[0];
    if (!item) {
      throw new Error("OpenAI Images API không trả về dữ liệu ảnh.");
    }

    let buffer: Buffer;
    let mimeType = "image/jpeg";

    if (item.b64_json) {
      buffer = Buffer.from(item.b64_json, "base64");
    } else if (item.url) {
      const fetched = await safeExternalFetch(item.url, {
        timeoutMs: 30_000,
        maxBytes: 15 * 1024 * 1024,
      });
      mimeType = fetched.contentType || "image/jpeg";
      buffer = fetched.buffer;
    } else {
      throw new Error("OpenAI Images API trả về phản hồi không chứa b64_json hoặc url.");
    }

    return this.saveBuffer(buffer, mimeType, "openai", Date.now() - start, finalPrompt, options.request ?? { current: options.prompt });
  }

  private async generateViaPollinations(
    finalPrompt: string,
    isPhoto: boolean,
    options: GenerateImageOptions,
  ): Promise<GeneratedImageResult> {
    const start = Date.now();
    const width = options.width ?? (isPhoto ? DEFAULT_PHOTO_WIDTH : DEFAULT_RAW_SIZE);
    const height = options.height ?? (isPhoto ? DEFAULT_PHOTO_HEIGHT : DEFAULT_RAW_SIZE);
    const model = options.model ?? DEFAULT_POLLINATIONS_MODEL;
    const seed = crypto.randomInt(1, 2_000_000_000);
    const timeoutMs = options.timeoutMs ?? DEFAULT_POLLINATIONS_TIMEOUT_MS;

    if (finalPrompt.length > 800) throw new Error("Mô tả ảnh dài quá 800 ký tự. Hãy rút gọn và giữ các chi tiết chính.");
    const url =
      `https://image.pollinations.ai/prompt/${encodeURIComponent(finalPrompt)}` +
      `?width=${width}&height=${height}&nologo=true&enhance=false&model=${encodeURIComponent(model)}&seed=${seed}`;

    const response = await fetch(url, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      throw new OperationHttpError(response.status, `Dịch vụ tạo ảnh trả về lỗi HTTP ${response.status}.`);
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().startsWith("image/")) {
      throw new Error(
        `Dịch vụ tạo ảnh không trả về dữ liệu ảnh hợp lệ (content-type: "${contentType || "unknown"}").`,
      );
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    return this.saveBuffer(buffer, contentType, "pollinations", Date.now() - start, finalPrompt, options.request ?? { current: options.prompt });
  }

  private async saveBuffer(
    buffer: Buffer,
    mimeType: string,
    provider: ImageGenProviderName,
    durationMs: number,
    finalPrompt: string,
    request?: ImageRequest,
  ): Promise<GeneratedImageResult> {
    if (buffer.byteLength === 0) {
      throw new Error("Ảnh tạo ra bị rỗng.");
    }
    if (buffer.byteLength > MAX_IMAGE_BYTES) {
      throw new Error(`Ảnh tạo ra vượt quá giới hạn 10MB (${buffer.byteLength} bytes).`);
    }

    if (request) await this.config.review?.(buffer, request);
    const ext = extFromContentType(mimeType);
    const stamp = new Date().toISOString().replace(/[:T-]/g, "").slice(0, 14);
    const suffix = crypto.randomBytes(3).toString("hex");
    const relPath = `generated/img-${stamp}-${suffix}${ext}`;

    const savedRel = await this.sandbox.writeBinaryFile(relPath, buffer, MAX_IMAGE_BYTES);
    return {
      relativePath: savedRel,
      bytes: buffer.byteLength,
      mimeType,
      provider,
      durationMs,
      finalPrompt,
    };
  }
}

export { ImageGeneratorService as PollinationsImageGenerator };
