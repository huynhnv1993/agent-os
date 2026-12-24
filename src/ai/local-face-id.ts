import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import os from "node:os";
import path from "node:path";
import * as ort from "onnxruntime-node";
import sharp from "sharp";
import type { FaceBox } from "../shared/interfaces.js";
import type { LocalMlCoordinator } from "./local-ml-coordinator.js";

export type { FaceBox };

export interface Point2D {
  x: number;
  y: number;
}

export interface DetectedFaceEmbedding {
  bbox: FaceBox;
  score: number;
  landmarks: [Point2D, Point2D, Point2D, Point2D, Point2D];
  embedding: Float32Array;
}

export type FaceModelPack = "antelopev2" | "buffalo_sc";

export interface FaceIdEngine {
  readonly modelName: string;
  readonly modelId?: string | undefined;
  readonly isReady: boolean;
  extractFaces(absImagePath: string): Promise<DetectedFaceEmbedding[]>;
  dispose(): Promise<void>;
}

export interface LocalFaceIdOptions {
  modelPack?: FaceModelPack | undefined;
  cacheDir?: string | undefined;
  detThreshold?: number | undefined;
  nmsThreshold?: number | undefined;
  maxFacesPerImage?: number | undefined;
  idleDisposeMs?: number | undefined;
  /** Enable Horizontal-Flip Test-Time Augmentation (InsightFace standard, boosts distant/tilted/AI face recall). Defaults to true. */
  enableFlipTta?: boolean | undefined;
  coordinator?: LocalMlCoordinator | undefined;
}

interface FaceModelPackSpec {
  id: FaceModelPack;
  displayName: string;
  subDir: string;
  detFilename: string;
  detUrl: string;
  recFilename: string;
  recUrl: string;
}

const FACE_MODEL_PACKS: Record<FaceModelPack, FaceModelPackSpec> = {
  antelopev2: {
    id: "antelopev2",
    displayName: "InsightFace antelopev2 (scrfd_10g + glintr100 ResNet100)",
    subDir: "antelopev2",
    detFilename: "scrfd_10g_bnkps.onnx",
    detUrl: "https://huggingface.co/immich-app/antelopev2/resolve/main/detection/model.onnx",
    recFilename: "glintr100.onnx",
    recUrl: "https://huggingface.co/immich-app/antelopev2/resolve/main/recognition/model.onnx",
  },
  buffalo_sc: {
    id: "buffalo_sc",
    displayName: "InsightFace buffalo_sc (det_500m + w600k_mbf MobileFaceNet)",
    subDir: "",
    detFilename: "det_500m.onnx",
    detUrl: "https://huggingface.co/WePrompt/buffalo_sc/resolve/main/det_500m.onnx",
    recFilename: "w600k_mbf.onnx",
    recUrl: "https://huggingface.co/WePrompt/buffalo_sc/resolve/main/w600k_mbf.onnx",
  },
};

const DET_INPUT_SIZE = 640;
const REC_INPUT_SIZE = 112;
const IDLE_DISPOSE_MS = 10 * 60_000;
const MODEL_PREPARATION_TIMEOUT_MS = 5 * 60_000;

export class FaceModelUnavailableError extends Error {
  public readonly code = "FACE_MODEL_UNAVAILABLE";
  constructor(public readonly missingFiles: string[]) {
    super(`Model khuôn mặt chưa sẵn sàng (${missingFiles.join(", ")}); chưa nhận diện/cắt/gửi ảnh. Model được chuẩn bị riêng ngoài lượt chat.`);
    this.name = "FaceModelUnavailableError";
  }
}

/**
 * Standard InsightFace / ArcFace 112x112 reference 5 facial landmarks:
 * [leftEye, rightEye, noseTip, leftMouthCorner, rightMouthCorner]
 */
export const ARCFACE_REF_LANDMARKS_112: readonly [Point2D, Point2D, Point2D, Point2D, Point2D] = [
  { x: 38.2946, y: 51.6963 },
  { x: 73.5318, y: 51.5014 },
  { x: 56.0252, y: 71.7366 },
  { x: 41.5493, y: 92.3655 },
  { x: 70.7299, y: 92.2041 },
];

export interface SimilarityTransform2D {
  /** Destination-to-source (inverse) affine coefficients: srcX = a*dstX - b*dstY + tx; srcY = b*dstX + a*dstY + ty */
  invA: number;
  invB: number;
  invTx: number;
  invTy: number;
}

/**
 * Closed-form 2D Umeyama similarity transform estimation (scale + rotation + translation)
 * mapping standard ArcFace 112x112 destination coordinates back to source image pixels.
 */
export function estimateInverseSimilarityTransform2D(
  srcPts: readonly Point2D[],
  dstPts: readonly Point2D[] = ARCFACE_REF_LANDMARKS_112,
): SimilarityTransform2D {
  const n = Math.min(srcPts.length, dstPts.length);
  let meanDstX = 0;
  let meanDstY = 0;
  let meanSrcX = 0;
  let meanSrcY = 0;
  for (let i = 0; i < n; i += 1) {
    meanDstX += dstPts[i]!.x;
    meanDstY += dstPts[i]!.y;
    meanSrcX += srcPts[i]!.x;
    meanSrcY += srcPts[i]!.y;
  }
  meanDstX /= n;
  meanDstY /= n;
  meanSrcX /= n;
  meanSrcY /= n;

  // Solve for (invA, invB) minimizing sum || [invA -invB; invB invA] * d_i - s_i ||^2
  let denom = 0;
  let numA = 0;
  let numB = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = dstPts[i]!.x - meanDstX;
    const dy = dstPts[i]!.y - meanDstY;
    const sx = srcPts[i]!.x - meanSrcX;
    const sy = srcPts[i]!.y - meanSrcY;
    denom += dx * dx + dy * dy;
    numA += dx * sx + dy * sy;
    numB += dx * sy - dy * sx;
  }

  const invA = denom > 1e-8 ? numA / denom : 1;
  const invB = denom > 1e-8 ? numB / denom : 0;
  const invTx = meanSrcX - (invA * meanDstX - invB * meanDstY);
  const invTy = meanSrcY - (invB * meanDstX + invA * meanDstY);

  return { invA, invB, invTx, invTy };
}

/**
 * Bilinearly warps an RGB image buffer using the inverse similarity transform into
 * a `[1, 3, 112, 112]` Float32 NCHW tensor normalized to `[-1, 1]` for ArcFace MobileFaceNet.
 */
export function warpAndNormalizeFace112(
  rgb: Uint8Array,
  width: number,
  height: number,
  landmarks: readonly Point2D[],
): Float32Array {
  const tf = estimateInverseSimilarityTransform2D(landmarks, ARCFACE_REF_LANDMARKS_112);
  const planeSize = REC_INPUT_SIZE * REC_INPUT_SIZE;
  const tensor = new Float32Array(3 * planeSize);

  for (let dy = 0; dy < REC_INPUT_SIZE; dy += 1) {
    const rowOffset = dy * REC_INPUT_SIZE;
    for (let dx = 0; dx < REC_INPUT_SIZE; dx += 1) {
      const sx = tf.invA * dx - tf.invB * dy + tf.invTx;
      const sy = tf.invB * dx + tf.invA * dy + tf.invTy;

      let r = 0;
      let g = 0;
      let b = 0;
      if (sx >= 0 && sy >= 0 && sx <= width - 1 && sy <= height - 1) {
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const x1 = Math.min(width - 1, x0 + 1);
        const y1 = Math.min(height - 1, y0 + 1);
        const wx = sx - x0;
        const wy = sy - y0;
        const w00 = (1 - wx) * (1 - wy);
        const w10 = wx * (1 - wy);
        const w01 = (1 - wx) * wy;
        const w11 = wx * wy;

        const i00 = (y0 * width + x0) * 3;
        const i10 = (y0 * width + x1) * 3;
        const i01 = (y1 * width + x0) * 3;
        const i11 = (y1 * width + x1) * 3;

        r = rgb[i00]! * w00 + rgb[i10]! * w10 + rgb[i01]! * w01 + rgb[i11]! * w11;
        g = rgb[i00 + 1]! * w00 + rgb[i10 + 1]! * w10 + rgb[i01 + 1]! * w01 + rgb[i11 + 1]! * w11;
        b = rgb[i00 + 2]! * w00 + rgb[i10 + 2]! * w10 + rgb[i01 + 2]! * w01 + rgb[i11 + 2]! * w11;
      }

      const idx = rowOffset + dx;
      tensor[idx] = (r - 127.5) / 127.5;
      tensor[planeSize + idx] = (g - 127.5) / 127.5;
      tensor[2 * planeSize + idx] = (b - 127.5) / 127.5;
    }
  }
  return tensor;
}

export function l2Normalize(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    sumSq += vec[i]! * vec[i]!;
  }
  const norm = Math.sqrt(sumSq);
  const out = new Float32Array(vec.length);
  if (norm <= 1e-12) return out;
  for (let i = 0; i < vec.length; i += 1) {
    out[i] = vec[i]! / norm;
  }
  return out;
}

/**
 * Horizontally mirrors a `[1, 3, 112, 112]` NCHW aligned face tensor for Test-Time Augmentation (Flip-TTA).
 * Averaging L2-normalized embeddings of original + horizontally flipped face is standard InsightFace practice
 * and improves cosine stability on distant, slightly tilted, and AI-generated faces (+0.03..0.07).
 */
export function horizontalFlipAlignedTensor112(tensor: Float32Array): Float32Array {
  const planeSize = REC_INPUT_SIZE * REC_INPUT_SIZE;
  const out = new Float32Array(tensor.length);
  for (let c = 0; c < 3; c += 1) {
    const cOff = c * planeSize;
    for (let y = 0; y < REC_INPUT_SIZE; y += 1) {
      const rowOff = cOff + y * REC_INPUT_SIZE;
      for (let x = 0; x < REC_INPUT_SIZE; x += 1) {
        out[rowOff + x] = tensor[rowOff + (REC_INPUT_SIZE - 1 - x)]!;
      }
    }
  }
  return out;
}

interface RawDetection {
  bbox: FaceBox;
  score: number;
  landmarks: [Point2D, Point2D, Point2D, Point2D, Point2D];
}

function iou(a: FaceBox, b: FaceBox): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  return inter / Math.max(1e-6, areaA + areaB - inter);
}

function runNms(dets: RawDetection[], nmsThresh: number, maxFaces: number): RawDetection[] {
  const sorted = [...dets].sort((a, b) => b.score - a.score);
  const kept: RawDetection[] = [];
  for (const cand of sorted) {
    if (kept.length >= maxFaces) break;
    if (kept.some((k) => iou(k.bbox, cand.bbox) > nmsThresh)) continue;
    kept.push(cand);
  }
  return kept;
}

async function ensureModelFile(destPath: string, url: string, timeoutMs: number): Promise<void> {
  try {
    const stat = await fs.stat(destPath);
    if (stat.size > 100_000) return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    throw new Error(`Không thể tải model sinh trắc học (${path.basename(destPath)}): HTTP ${res.status}`);
  }
  if (!res.body) throw new Error(`Model download has no body: ${path.basename(destPath)}`);
  const tmpPath = `${destPath}.tmp-${randomUUID()}`;
  try {
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(tmpPath, { flags: "wx" }));
    if ((await fs.stat(tmpPath)).size <= 100_000) throw new Error(`Model download is incomplete: ${path.basename(destPath)}`);
    await fs.rename(tmpPath, destPath);
  } finally {
    await fs.rm(tmpPath, { force: true });
  }
}

/**
 * 100% Local Biometric Face Recognition Engine powered by InsightFace `antelopev2`
 * (`scrfd_10g_bnkps.onnx` SCRFD-10GF + `glintr100.onnx` ArcFace ResNet100 trained on Glint360K)
 * with fallback option to lightweight `buffalo_sc` on `onnxruntime-node` + `sharp`.
 * - Zero cloud calls, zero extra npm packages.
 * - Automatic padded-border retry for tight close-up selfies & avatars.
 * - Lazy-loaded and automatically disposed after 10 min idle.
 */
export class LocalFaceIdService implements FaceIdEngine {
  public readonly modelId: FaceModelPack;
  public readonly modelName: string;
  private readonly pack: FaceModelPackSpec;
  private readonly cacheDir: string;
  private readonly detThreshold: number;
  private readonly nmsThreshold: number;
  private readonly maxFacesPerImage: number;
  private readonly idleDisposeMs: number;
  private readonly enableFlipTta: boolean;
  private readonly coordinator: LocalMlCoordinator | undefined;
  private detSession: ort.InferenceSession | null = null;
  private recSession: ort.InferenceSession | null = null;
  private loadPromise: Promise<void> | null = null;
  private preparationPromise: Promise<void> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: LocalFaceIdOptions = {}) {
    const packId = options.modelPack ?? "antelopev2";
    this.pack = FACE_MODEL_PACKS[packId];
    this.modelId = this.pack.id;
    this.modelName = this.pack.displayName;
    const baseCacheDir = options.cacheDir ?? path.join(os.homedir(), ".cache", "cuc-suc-face");
    this.cacheDir = this.pack.subDir ? path.join(baseCacheDir, this.pack.subDir) : baseCacheDir;
    this.detThreshold = options.detThreshold ?? 0.5;
    this.nmsThreshold = options.nmsThreshold ?? 0.4;
    this.maxFacesPerImage = options.maxFacesPerImage ?? 25;
    this.idleDisposeMs = options.idleDisposeMs ?? IDLE_DISPOSE_MS;
    this.enableFlipTta = options.enableFlipTta ?? true;
    this.coordinator = options.coordinator;
    this.coordinator?.register({
      id: "faceid",
      label: `Face ID (${this.modelId})`,
      weightMb: packId === "antelopev2" ? 400 : 80,
      isReady: () => this.isReady,
      dispose: () => this.dispose(),
    });
  }

  public get isReady(): boolean {
    return this.detSession !== null && this.recSession !== null;
  }

  public async getModelCacheStatus(): Promise<{ ready: boolean; missingFiles: string[] }> {
    const missingFiles: string[] = [];
    for (const filename of [this.pack.detFilename, this.pack.recFilename]) {
      const stat = await fs.stat(path.join(this.cacheDir, filename)).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return null;
        throw err;
      });
      if (!stat || stat.size <= 100_000) missingFiles.push(filename);
    }
    return { ready: missingFiles.length === 0, missingFiles };
  }

  /** Prepare persistent assets outside conversational inference; downloads never hold a chat turn. */
  public prepareModelFiles(timeoutMs = MODEL_PREPARATION_TIMEOUT_MS): Promise<void> {
    if (!this.preparationPromise) {
      this.preparationPromise = Promise.allSettled([
        ensureModelFile(path.join(this.cacheDir, this.pack.detFilename), this.pack.detUrl, timeoutMs),
        ensureModelFile(path.join(this.cacheDir, this.pack.recFilename), this.pack.recUrl, timeoutMs),
      ]).then(results => {
        const failure = results.find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      }).finally(() => { this.preparationPromise = null; });
    }
    return this.preparationPromise;
  }

  private scheduleIdleDispose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.idleDisposeMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      if (this.coordinator) {
        void this.coordinator.disposeIfIdle("faceid").then(disposed => {
          if (!disposed) this.scheduleIdleDispose();
        });
      } else void this.dispose();
    }, this.idleDisposeMs);
    this.idleTimer.unref();
  }

  private async ensureSessions(): Promise<{
    det: ort.InferenceSession;
    rec: ort.InferenceSession;
  }> {
    if (this.detSession && this.recSession) {
      return { det: this.detSession, rec: this.recSession };
    }
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        const detPath = path.join(this.cacheDir, this.pack.detFilename);
        const recPath = path.join(this.cacheDir, this.pack.recFilename);
        const cache = await this.getModelCacheStatus();
        if (!cache.ready) throw new FaceModelUnavailableError(cache.missingFiles);
        const sessions = await Promise.allSettled([
          ort.InferenceSession.create(detPath, {
            executionProviders: ["cpu"],
            graphOptimizationLevel: "all",
          }),
          ort.InferenceSession.create(recPath, {
            executionProviders: ["cpu"],
            graphOptimizationLevel: "all",
          }),
        ]);
        const failed = sessions.find(result => result.status === "rejected");
        if (failed?.status === "rejected") {
          await Promise.all(sessions.map(result => result.status === "fulfilled"
            ? result.value.release().catch(() => undefined) : Promise.resolve()));
          throw failed.reason;
        }
        const [det, rec] = sessions;
        if (det?.status !== "fulfilled" || rec?.status !== "fulfilled") throw new Error("Incomplete face sessions");
        this.detSession = det.value;
        this.recSession = rec.value;
      })().finally(() => {
        this.loadPromise = null;
      });
    }
    await this.loadPromise;
    return { det: this.detSession!, rec: this.recSession! };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async detectRawFaces(
    det: ort.InferenceSession,
    rgbBuf: Buffer,
    width: number,
    height: number,
  ): Promise<RawDetection[]> {
    const detScale = Math.min(DET_INPUT_SIZE / width, DET_INPUT_SIZE / height);
    const resizedW = Math.max(1, Math.round(width * detScale));
    const resizedH = Math.max(1, Math.round(height * detScale));

    const letterboxBuf = await sharp(rgbBuf, {
      raw: { width, height, channels: 3 },
    })
      .resize(resizedW, resizedH, { fit: "fill" })
      .extend({
        top: 0,
        left: 0,
        bottom: DET_INPUT_SIZE - resizedH,
        right: DET_INPUT_SIZE - resizedW,
        background: { r: 0, g: 0, b: 0 },
      })
      .raw()
      .toBuffer();

    const detPlane = DET_INPUT_SIZE * DET_INPUT_SIZE;
    const detData = new Float32Array(3 * detPlane);
    for (let i = 0; i < detPlane; i += 1) {
      const p = i * 3;
      detData[i] = (letterboxBuf[p]! - 127.5) / 128.0;
      detData[detPlane + i] = (letterboxBuf[p + 1]! - 127.5) / 128.0;
      detData[2 * detPlane + i] = (letterboxBuf[p + 2]! - 127.5) / 128.0;
    }

    const detInputName = det.inputNames[0]!;
    const detOut = await det.run({
      [detInputName]: new ort.Tensor("float32", detData, [1, 3, DET_INPUT_SIZE, DET_INPUT_SIZE]),
    });

    const strides = [8, 16, 32] as const;
    const outputs = Object.values(detOut);
    const candidates: RawDetection[] = [];

    for (const stride of strides) {
      const gridW = DET_INPUT_SIZE / stride;
      const gridH = DET_INPUT_SIZE / stride;
      const expectedRows = gridW * gridH * 2;
      const scoreTensor = outputs.find((t) => t.dims[0] === expectedRows && t.dims[1] === 1);
      const bboxTensor = outputs.find((t) => t.dims[0] === expectedRows && t.dims[1] === 4);
      const kpsTensor = outputs.find((t) => t.dims[0] === expectedRows && t.dims[1] === 10);
      if (!scoreTensor || !bboxTensor || !kpsTensor) continue;

      const scores = scoreTensor.data as Float32Array;
      const bboxes = bboxTensor.data as Float32Array;
      const kps = kpsTensor.data as Float32Array;

      for (let row = 0; row < expectedRows; row += 1) {
        const score = scores[row]!;
        if (score < this.detThreshold) continue;

        const cellIdx = row >> 1;
        const cx = (cellIdx % gridW) * stride;
        const cy = Math.floor(cellIdx / gridW) * stride;

        const bOff = row * 4;
        const x1 = Math.max(0, (cx - bboxes[bOff]! * stride) / detScale);
        const y1 = Math.max(0, (cy - bboxes[bOff + 1]! * stride) / detScale);
        const x2 = Math.min(width, (cx + bboxes[bOff + 2]! * stride) / detScale);
        const y2 = Math.min(height, (cy + bboxes[bOff + 3]! * stride) / detScale);

        const kOff = row * 10;
        const landmarks: [Point2D, Point2D, Point2D, Point2D, Point2D] = [
          { x: (cx + kps[kOff]! * stride) / detScale, y: (cy + kps[kOff + 1]! * stride) / detScale },
          { x: (cx + kps[kOff + 2]! * stride) / detScale, y: (cy + kps[kOff + 3]! * stride) / detScale },
          { x: (cx + kps[kOff + 4]! * stride) / detScale, y: (cy + kps[kOff + 5]! * stride) / detScale },
          { x: (cx + kps[kOff + 6]! * stride) / detScale, y: (cy + kps[kOff + 7]! * stride) / detScale },
          { x: (cx + kps[kOff + 8]! * stride) / detScale, y: (cy + kps[kOff + 9]! * stride) / detScale },
        ];

        candidates.push({
          bbox: { x1, y1, x2, y2 },
          score,
          landmarks,
        });
      }
    }

    return runNms(candidates, this.nmsThreshold, this.maxFacesPerImage);
  }

  public async extractFaces(absImagePath: string): Promise<DetectedFaceEmbedding[]> {
    return this.enqueue(async () => {
      const runExtract = async (): Promise<DetectedFaceEmbedding[]> => {
        const { det, rec } = await this.ensureSessions();
        this.scheduleIdleDispose();

        // 1. Decode original image (auto-rotate EXIF so phone portrait photos are upright!)
        const origSharp = sharp(absImagePath).rotate();
        const origRaw = await origSharp
          .removeAlpha()
          .toColorspace("srgb")
          .raw()
          .toBuffer({ resolveWithObject: true });

        const origW = origRaw.info.width;
        const origH = origRaw.info.height;
        if (origW < 16 || origH < 16) return [];

        // 2. Run SCRFD detection; if 0 faces found (e.g. tight close-up selfie / cropped avatar),
        //    retry ONCE with a 25% neutral border so face boundaries sit comfortably inside the frame.
        let warpBuf = origRaw.data;
        let warpW = origW;
        let warpH = origH;
        let borderOffset = 0;

        let faces = await this.detectRawFaces(det, origRaw.data, origW, origH);
        if (faces.length === 0) {
          borderOffset = Math.max(24, Math.round(Math.max(origW, origH) * 0.25));
          const paddedRaw = await sharp(origRaw.data, {
            raw: { width: origW, height: origH, channels: 3 },
          })
            .extend({
              top: borderOffset,
              bottom: borderOffset,
              left: borderOffset,
              right: borderOffset,
              background: { r: 128, g: 128, b: 128 },
            })
            .raw()
            .toBuffer({ resolveWithObject: true });

          faces = await this.detectRawFaces(det, paddedRaw.data, paddedRaw.info.width, paddedRaw.info.height);
          if (faces.length === 0) return [];
          warpBuf = paddedRaw.data;
          warpW = paddedRaw.info.width;
          warpH = paddedRaw.info.height;
        }

        // 3. Align each face to 112x112 via Umeyama 5-point warp & extract L2-normalized 512d embedding
        const recInputName = rec.inputNames[0]!;
        const recOutputName = rec.outputNames[0]!;
        const warpRgb = new Uint8Array(warpBuf.buffer, warpBuf.byteOffset, warpBuf.byteLength);
        const results: DetectedFaceEmbedding[] = [];

        for (const face of faces) {
          const alignedTensor = warpAndNormalizeFace112(warpRgb, warpW, warpH, face.landmarks);
          const recOut = await rec.run({
            [recInputName]: new ort.Tensor("float32", alignedTensor, [1, 3, REC_INPUT_SIZE, REC_INPUT_SIZE]),
          });
          const normOrig = l2Normalize(recOut[recOutputName]!.data as Float32Array);

          let finalEmb = normOrig;
          if (this.enableFlipTta) {
            const flippedTensor = horizontalFlipAlignedTensor112(alignedTensor);
            const flipOut = await rec.run({
              [recInputName]: new ort.Tensor("float32", flippedTensor, [1, 3, REC_INPUT_SIZE, REC_INPUT_SIZE]),
            });
            const normFlip = l2Normalize(flipOut[recOutputName]!.data as Float32Array);
            const summed = new Float32Array(normOrig.length);
            for (let i = 0; i < normOrig.length; i += 1) {
              summed[i] = normOrig[i]! + normFlip[i]!;
            }
            finalEmb = l2Normalize(summed);
          }

          const mappedBbox: FaceBox =
            borderOffset > 0
              ? {
                  x1: Math.max(0, Math.min(origW, face.bbox.x1 - borderOffset)),
                  y1: Math.max(0, Math.min(origH, face.bbox.y1 - borderOffset)),
                  x2: Math.max(0, Math.min(origW, face.bbox.x2 - borderOffset)),
                  y2: Math.max(0, Math.min(origH, face.bbox.y2 - borderOffset)),
                }
              : face.bbox;
          const mappedLandmarks: [Point2D, Point2D, Point2D, Point2D, Point2D] =
            borderOffset > 0
              ? [
                  { x: face.landmarks[0].x - borderOffset, y: face.landmarks[0].y - borderOffset },
                  { x: face.landmarks[1].x - borderOffset, y: face.landmarks[1].y - borderOffset },
                  { x: face.landmarks[2].x - borderOffset, y: face.landmarks[2].y - borderOffset },
                  { x: face.landmarks[3].x - borderOffset, y: face.landmarks[3].y - borderOffset },
                  { x: face.landmarks[4].x - borderOffset, y: face.landmarks[4].y - borderOffset },
                ]
              : face.landmarks;

          results.push({
            bbox: mappedBbox,
            score: face.score,
            landmarks: mappedLandmarks,
            embedding: finalEmb,
          });
        }

        return results;
      };

      if (this.coordinator) {
        return this.coordinator.withLease("faceid", runExtract);
      }
      return runExtract();
    });
  }

  public async dispose(): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const det = this.detSession;
    const rec = this.recSession;
    this.detSession = null;
    this.recSession = null;
    await Promise.all([
      det?.release().catch(() => undefined),
      rec?.release().catch(() => undefined),
    ]);
  }
}
