import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { ImageAnnotationItem } from "../ai/action-schema.js";
import type { FaceBox } from "../ai/local-face-id.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import { calibrateFaceConfidencePct, type FaceSlotAnalysis } from "../storage/face-store.js";

function stripAccents(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

/**
 * Deterministic 0ms detector for follow-up text messages that refer to a recently
 * shared photo in the active thread (ADR-2 Anaphoric Guard).
 * Keeps vision tokens at 0 on ordinary text chat while enabling split-turn photo follow-ups.
 */
const VISUAL_ANAPHORA_PATTERN =
  /(?:trong\s+anh|trong\s+hinh|tren\s+anh|tren\s+hinh|vao\s+anh|vao\s+hinh|len\s+anh|len\s+hinh|anh\s+(?:nay|tren|vua\s+gui|vua\s+roi|do|kia)|hinh\s+(?:nay|tren|vua\s+gui|do|kia)|tam\s+(?:nay|tren|anh|hinh)|buc\s+(?:anh|hinh)|ban\s+ve|so\s+do|mat\s+bang|\bdiagram\b|\blayout\b|co\s+ai\s+(?:trong|o\s+trong)|con\s+ai\s+nua|day\s+co\s+phai|nguoi\s+(?:trong\s+anh|ben\s+trai|ben\s+phai|o\s+giua|kia|nay)|ben\s+trai|ben\s+phai|\bcrop\b|cat\s+(?:anh|mat|hinh|khuon\s+mat)|sua\s+anh|chinh\s+anh|khoanh(?:\s+vung|\s+tron|\s+do)?|danh\s+dau|chu\s+thich|to\s+vung|ve\s+len|truc\s+quan|nhan\s+dien|khuon\s+mat|mat\s+(?:anh|em|ai|chu\s+tit)|zoom\s+(?:mat|vao))/i;

export function hasVisualAnaphoraCue(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 3) return false;
  return VISUAL_ANAPHORA_PATTERN.test(stripAccents(clean));
}

/**
 * Deterministic 0ms detector for photo captions that ask about image content or
 * request face identification / cropping / editing — used to steer Tier-2 toward HANDOFF.
 */
const PHOTO_QUESTION_OR_TASK_PATTERN =
  /(?:\?|co\s+ai|ai\s+(?:day|vay|the|nhi|kia)|day\s+(?:la|co\s+phai)|phai\s+khong|nhan\s+ra|nhan\s+dien|dinh\s+danh|khoanh\s+vung|khoanh|danh\s+dau|chu\s+thich|danh\s+so|ve\s+khung|ban\s+ve|so\s+do|mat\s+bang|truc\s+quan|xem\s+(?:giup|ho|thu|di)|doc\s+(?:giup|ho|anh)|dich\s+(?:giup|ho|anh)|\bcrop\b|cat\s+(?:anh|mat|hinh)|sua\s+anh|chinh\s+anh|bien\s+thanh|ghep\s+anh|nhan\s+xet|danh\s+gia|bao\s+nhieu\s+nguoi)/i;

export function isPhotoQuestionOrTask(caption: string): boolean {
  const clean = caption.trim();
  if (clean.length < 2) return false;
  return PHOTO_QUESTION_OR_TASK_PATTERN.test(stripAccents(clean));
}

/**
 * Deterministic 0ms detector for prompts asking to identify, count, locate,
 * or annotate people/faces in an attached photo.
 */
const FACE_ID_QUERY_PATTERN =
  /(?:co\s+ai|con\s+ai|ai\s+(?:trong|day|vay|the|nhi|kia|o\s+trong)|day\s+(?:la|co\s+phai)|phai\s+(?:chu\s+tit|anh|em|chi|khong)|nhan\s+dien|dinh\s+danh|khoanh\s+vung|ve\s+khung|danh\s+so|bao\s+nhieu\s+(?:nguoi|mat|khuon\s+mat)|tim\s+(?:xem\s+co\s+)?mat|co\s+mat\s+ai|nguoi\s+nao|ai\s+quen)/i;

export function isFaceIdentificationQuery(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 3) return false;
  return FACE_ID_QUERY_PATTERN.test(stripAccents(clean));
}

export interface CropTargetResolution {
  selected: FaceSlotAnalysis[];
  reason: string;
}

const SELF_ALIASES = new Set(["self", "me", "toi", "anh", "em", "minh", "tao", "tui"]);

/**
 * Resolves which spatial face slot(s) to crop based on explicit `faceIndex` or semantic `target`.
 */
export function resolveCropTargetSlots(
  slots: FaceSlotAnalysis[],
  options: {
    target?: string | undefined;
    faceIndex?: number | undefined;
    senderUserId: number;
    senderUsername?: string | undefined;
    senderDisplayName?: string | undefined;
    maxCrops?: number | undefined;
  },
): CropTargetResolution {
  const maxCrops = Math.max(1, Math.min(4, options.maxCrops ?? 4));
  if (slots.length === 0) {
    return { selected: [], reason: "no_faces" };
  }

  // 1. Explicit 1-based spatial faceIndex (left-to-right)
  if (options.faceIndex !== undefined) {
    const slot = slots.find((s) => s.index === options.faceIndex);
    if (slot) {
      return { selected: [slot], reason: `face_index_${slot.index}` };
    }
    return { selected: [], reason: `face_index_out_of_range_${options.faceIndex}` };
  }

  const rawTarget = (options.target ?? "").trim();
  const normTarget = stripAccents(rawTarget).replace(/^@+/, "").trim();

  // 2. No target or "all"
  if (!normTarget || normTarget === "all" || normTarget === "tat ca" || normTarget === "moi nguoi") {
    return { selected: slots.slice(0, maxCrops), reason: slots.length === 1 ? "single_face" : "all_faces" };
  }

  // 3. Spatial keywords ("trai", "phai", "giua")
  if (/(?:^|\b)(?:trai|left)(?:\b|$)/.test(normTarget)) {
    return { selected: [slots[0]!], reason: "spatial_left" };
  }
  if (/(?:^|\b)(?:phai|right)(?:\b|$)/.test(normTarget)) {
    return { selected: [slots[slots.length - 1]!], reason: "spatial_right" };
  }
  if (/(?:^|\b)(?:giua|middle|center)(?:\b|$)/.test(normTarget)) {
    return { selected: [slots[Math.floor(slots.length / 2)]!], reason: "spatial_middle" };
  }

  // 4. Self-reference ("self", "anh", "toi", "minh", or sender's own username/displayName)
  const senderNormUser = options.senderUsername ? stripAccents(options.senderUsername).replace(/^@+/, "") : "";
  const senderNormName = options.senderDisplayName ? stripAccents(options.senderDisplayName) : "";
  const isSelfTarget =
    SELF_ALIASES.has(normTarget) ||
    (senderNormUser.length > 0 && normTarget === senderNormUser) ||
    (senderNormName.length > 0 && (normTarget === senderNormName || senderNormName.includes(normTarget)));

  if (isSelfTarget) {
    const selfSlots = slots.filter((s) => s.match?.userId === options.senderUserId);
    if (selfSlots.length > 0) {
      return { selected: selfSlots.slice(0, 1), reason: "matched_self" };
    }
    // If image has 2 faces and exactly 1 belongs to another confirmed member, the remaining unmatched slot
    // is NOT auto-assumed blindly unless requested via faceIndex — return empty with helpful diagnostic.
    return { selected: [], reason: "self_not_matched" };
  }

  // 5. Named member match (username or displayName substring)
  const namedSlots = slots.filter((s) => {
    if (!s.match) return false;
    const u = s.match.username ? stripAccents(s.match.username).replace(/^@+/, "") : "";
    const d = stripAccents(s.match.displayName);
    return (u.length > 0 && (u === normTarget || u.includes(normTarget) || normTarget.includes(u))) ||
      d.includes(normTarget) ||
      normTarget.includes(d);
  });
  if (namedSlots.length > 0) {
    return { selected: namedSlots.slice(0, maxCrops), reason: "matched_named_member" };
  }

  return { selected: [], reason: `target_not_found:${rawTarget}` };
}

export interface CroppedFaceOutput {
  slot: FaceSlotAnalysis;
  relativePath: string;
  absolutePath: string;
  width: number;
  height: number;
  bytes: number;
}

/**
 * Computes an integer pixel extract rectangle around a face bounding box with symmetric
 * padding (default 45% around bbox width/height, extra headroom on top for hair/head),
 * strictly clamped inside `[0..imgWidth, 0..imgHeight]`.
 */
export function computePaddedCropRect(
  bbox: FaceBox,
  imgWidth: number,
  imgHeight: number,
  paddingRatio = 0.45,
): { left: number; top: number; width: number; height: number } {
  const pad = Math.max(0.15, Math.min(1.2, paddingRatio));
  const bw = Math.max(8, bbox.x2 - bbox.x1);
  const bh = Math.max(8, bbox.y2 - bbox.y1);
  const padX = bw * pad;
  const padTop = bh * (pad * 1.15); // slightly extra headroom for hair/forehead
  const padBottom = bh * (pad * 0.95);

  const left = Math.max(0, Math.floor(bbox.x1 - padX));
  const top = Math.max(0, Math.floor(bbox.y1 - padTop));
  const right = Math.min(imgWidth, Math.ceil(bbox.x2 + padX));
  const bottom = Math.min(imgHeight, Math.ceil(bbox.y2 + padBottom));

  return {
    left,
    top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

/**
 * Deterministically crops selected face slots from the EXIF-normalized source image using `sharp`,
 * writing clean JPEG files into `outputs/` inside the sandbox workspace (0 API calls, pixel-faithful).
 */
export async function cropFaceSlotsToSandbox(
  sandbox: SandboxFs,
  sourceAbsPath: string,
  slots: FaceSlotAnalysis[],
  paddingRatio = 0.45,
): Promise<CroppedFaceOutput[]> {
  if (slots.length === 0) return [];

  // Normalize EXIF orientation once so bbox coordinates from LocalFaceIdService align 1:1
  const normalized = await sharp(sourceAbsPath)
    .rotate()
    .removeAlpha()
    .toColorspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });

  const imgW = normalized.info.width;
  const imgH = normalized.info.height;
  const results: CroppedFaceOutput[] = [];
  const outputsDir = path.resolve(sandbox.rootDir, "outputs");
  await fs.mkdir(outputsDir, { recursive: true });

  for (const slot of slots) {
    const rect = computePaddedCropRect(slot.bbox, imgW, imgH, paddingRatio);
    const filename = `crop-face-${slot.index}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}.jpg`;
    const relativePath = `outputs/${filename}`;
    const absolutePath = path.resolve(sandbox.rootDir, relativePath);

    let pipeline = sharp(normalized.data, {
      raw: { width: imgW, height: imgH, channels: 3 },
    }).extract(rect);

    // Gently upscale tiny full-body crops (< 160px wide) so Telegram displays a sharp preview
    let outW = rect.width;
    let outH = rect.height;
    if (rect.width < 160) {
      const scale = Math.min(2.5, 220 / rect.width);
      outW = Math.round(rect.width * scale);
      outH = Math.round(rect.height * scale);
      pipeline = pipeline.resize(outW, outH, { kernel: "lanczos3" });
    }

    const buf = await pipeline.jpeg({ quality: 94 }).toBuffer();
    await fs.writeFile(absolutePath, buf);

    results.push({
      slot,
      relativePath,
      absolutePath,
      width: outW,
      height: outH,
      bytes: buf.byteLength,
    });
  }

  return results;
}

export interface AnnotatedPhotoOutput {
  relativePath: string;
  absolutePath: string;
  width: number;
  height: number;
  bytes: number;
  totalFaces: number;
  matchedCount: number;
}

function sanitizeSvgLabel(input: string, maxLen = 18): string {
  // Strip astral emoji/symbol planes that librsvg on Windows may render as missing boxes
  const clean = input
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
  return clean
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildSlotLabelText(slot: FaceSlotAnalysis): {
  text: string;
  stroke: string;
  accent: string;
  dashed: boolean;
} {
  const m = slot.match;
  if (!m) {
    return {
      text: `#${slot.index}`,
      stroke: "#e2e8f0",
      accent: "#94a3b8",
      dashed: true,
    };
  }
  const pct = calibrateFaceConfidencePct(m.similarity);
  const shortName = (m.displayName || (m.username ? `@${m.username}` : `user:${m.userId}`))
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]/gu, "")
    .trim();
  const display = shortName.length > 14 ? `${shortName.slice(0, 13)}…` : shortName;
  if (m.confidence === "high") {
    return {
      text: `#${slot.index} ${display} (${pct}%)`,
      stroke: "#22c55e",
      accent: "#22c55e",
      dashed: false,
    };
  }
  return {
    text: `#${slot.index} ?${display} (${pct}%)`,
    stroke: "#f59e0b",
    accent: "#f59e0b",
    dashed: false,
  };
}

/**
 * Builds an SVG overlay annotating all detected faces (`#1..#N` left-to-right) with
 * color-coded bounding boxes and collision-avoiding name/confidence badges.
 */
export function buildFaceAnnotationSvg(
  imgW: number,
  imgH: number,
  slots: FaceSlotAnalysis[],
): string {
  const minDim = Math.min(imgW, imgH);
  const strokeW = Math.max(2, Math.min(6, Math.round(minDim / 260)));
  const fontSize = Math.max(13, Math.min(26, Math.round(minDim / 44)));
  const badgeH = Math.round(fontSize * 1.55);
  const padX = Math.round(fontSize * 0.55);
  const cornerR = Math.max(4, Math.round(strokeW * 2));

  interface PlacedBox {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }
  const placedBadges: PlacedBox[] = [];
  const overlapsAny = (b: PlacedBox): boolean =>
    placedBadges.some((p) => !(b.x2 <= p.x1 || b.x1 >= p.x2 || b.y2 <= p.y1 || b.y1 >= p.y2));

  const elements: string[] = [];

  for (const slot of slots) {
    const x1 = Math.max(1, Math.round(slot.bbox.x1));
    const y1 = Math.max(1, Math.round(slot.bbox.y1));
    const bw = Math.max(12, Math.round(slot.bbox.x2 - slot.bbox.x1));
    const bh = Math.max(12, Math.round(slot.bbox.y2 - slot.bbox.y1));
    const { text, stroke, accent, dashed } = buildSlotLabelText(slot);
    const safeText = sanitizeSvgLabel(text, 28);

    // Draw face bounding box with subtle dark outer halo for contrast on bright backgrounds
    const dashAttr = dashed ? ` stroke-dasharray="${strokeW * 3},${strokeW * 2}"` : "";
    elements.push(
      `<rect x="${x1}" y="${y1}" width="${bw}" height="${bh}" rx="${cornerR}" fill="none" stroke="rgba(0,0,0,0.55)" stroke-width="${strokeW + 2}"${dashAttr} />`,
      `<rect x="${x1}" y="${y1}" width="${bw}" height="${bh}" rx="${cornerR}" fill="none" stroke="${stroke}" stroke-width="${strokeW}"${dashAttr} />`,
    );

    // Approximate badge width for bold sans-serif text
    const approxCharW = fontSize * 0.62;
    const badgeW = Math.min(imgW - 8, Math.max(Math.round(fontSize * 2.1), Math.round(text.length * approxCharW + padX * 2 + 6)));
    let bx = Math.round(x1 + bw / 2 - badgeW / 2);
    bx = Math.max(4, Math.min(imgW - badgeW - 4, bx));

    // Prefer above bbox; fallback below bbox if too close to top or colliding with an existing badge
    let by = y1 - badgeH - 5;
    if (by < 4) {
      by = Math.min(imgH - badgeH - 4, y1 + bh + 5);
    }
    let candidate: PlacedBox = { x1: bx, y1: by, x2: bx + badgeW, y2: by + badgeH };
    if (overlapsAny(candidate)) {
      const aboveShift = by - badgeH - 3;
      const belowBox = Math.min(imgH - badgeH - 4, y1 + bh + 5);
      const tryAbove: PlacedBox = { x1: bx, y1: aboveShift, x2: bx + badgeW, y2: aboveShift + badgeH };
      const tryBelow: PlacedBox = { x1: bx, y1: belowBox, x2: bx + badgeW, y2: belowBox + badgeH };
      if (aboveShift >= 4 && !overlapsAny(tryAbove)) {
        by = aboveShift;
        candidate = tryAbove;
      } else if (!overlapsAny(tryBelow)) {
        by = belowBox;
        candidate = tryBelow;
      }
    }
    placedBadges.push(candidate);

    const textY = Math.round(by + badgeH * 0.72);
    elements.push(
      `<rect x="${bx}" y="${by}" width="${badgeW}" height="${badgeH}" rx="${Math.round(badgeH * 0.25)}" fill="rgba(15,23,42,0.86)" stroke="${accent}" stroke-width="1.5" />`,
      `<text x="${bx + Math.round(badgeW / 2)}" y="${textY}" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#ffffff">${safeText}</text>`,
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${imgW}" height="${imgH}" viewBox="0 0 ${imgW} ${imgH}">${elements.join("")}</svg>`;
}

/**
 * Composites bounding boxes and member identity badges directly onto the EXIF-normalized
 * original photo (0 API cost, pixel-faithful, <300ms local) and saves into `outputs/`.
 */
export async function annotateFaceSlotsToSandbox(
  sandbox: SandboxFs,
  sourceAbsPath: string,
  slots: FaceSlotAnalysis[],
): Promise<AnnotatedPhotoOutput> {
  const normalized = await sharp(sourceAbsPath)
    .rotate()
    .removeAlpha()
    .toColorspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });

  const imgW = normalized.info.width;
  const imgH = normalized.info.height;
  const svg = buildFaceAnnotationSvg(imgW, imgH, slots);

  const outputsDir = path.resolve(sandbox.rootDir, "outputs");
  await fs.mkdir(outputsDir, { recursive: true });
  const filename = `annotated-faces-${Date.now()}-${Math.random().toString(16).slice(2, 6)}.jpg`;
  const relativePath = `outputs/${filename}`;
  const absolutePath = path.resolve(sandbox.rootDir, relativePath);

  const buf = await sharp(normalized.data, {
    raw: { width: imgW, height: imgH, channels: 3 },
  })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .jpeg({ quality: 92 })
    .toBuffer();

  await fs.writeFile(absolutePath, buf);

  return {
    relativePath,
    absolutePath,
    width: imgW,
    height: imgH,
    bytes: buf.byteLength,
    totalFaces: slots.length,
    matchedCount: slots.filter((s) => s.match !== null).length,
  };
}

export interface AnnotatedDiagramOutput {
  relativePath: string;
  absolutePath: string;
  width: number;
  height: number;
  bytes: number;
  annotationCount: number;
}

const DIAGRAM_PALETTE: Record<ImageAnnotationItem["color"], { stroke: string; fill: string }> = {
  red: { stroke: "#ef4444", fill: "rgba(239,68,68,0.14)" },
  amber: { stroke: "#f59e0b", fill: "rgba(245,158,11,0.16)" },
  blue: { stroke: "#3b82f6", fill: "rgba(59,130,246,0.14)" },
  green: { stroke: "#22c55e", fill: "rgba(34,197,94,0.14)" },
};

/**
 * Reads EXIF-normalized pixel dimensions of a local image without modifying it.
 */
export async function getNormalizedImageDimensions(
  sourceAbsPath: string,
): Promise<{ width: number; height: number } | null> {
  try {
    const meta = await sharp(sourceAbsPath).metadata();
    if (!meta.width || !meta.height) return null;
    const rotated = meta.orientation !== undefined && meta.orientation >= 5 && meta.orientation <= 8;
    return {
      width: rotated ? meta.height : meta.width,
      height: rotated ? meta.width : meta.height,
    };
  } catch {
    return null;
  }
}

/**
 * Builds a clean SVG overlay with shapes (`circle`, `rect`, `arrow`) and numbered,
 * collision-avoiding callout badges (`#1..#N <label>`) positioned by percentage coordinates (`0..100`).
 */
export function buildImageAnnotationSvg(
  imgW: number,
  imgH: number,
  annotations: readonly ImageAnnotationItem[],
): string {
  const minDim = Math.min(imgW, imgH);
  const strokeW = Math.max(3, Math.min(7, Math.round(minDim / 210)));
  const fontSize = Math.max(14, Math.min(26, Math.round(minDim / 42)));
  const badgeH = Math.round(fontSize * 1.6);
  const padX = Math.round(fontSize * 0.55);

  interface PlacedBox {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }
  const placedBadges: PlacedBox[] = [];
  const overlapsAny = (b: PlacedBox): boolean =>
    placedBadges.some((p) => !(b.x2 <= p.x1 || b.x1 >= p.x2 || b.y2 <= p.y1 || b.y1 >= p.y2));

  const clampX = (x: number): number => Math.max(4, Math.min(imgW - 4, Math.round(x)));
  const clampY = (y: number): number => Math.max(4, Math.min(imgH - 4, Math.round(y)));

  const elements: string[] = [];

  for (let idx = 0; idx < annotations.length; idx += 1) {
    const item = annotations[idx]!;
    const palette = DIAGRAM_PALETTE[item.color];
    const num = idx + 1;
    let anchorX = clampX((item.xPct / 100) * imgW);
    let anchorTopY = clampY((item.yPct / 100) * imgH);
    let anchorBottomY = anchorTopY;

    if (item.shape === "rect") {
      const rw = Math.max(24, Math.round(((item.wPct ?? 14) / 100) * imgW));
      const rh = Math.max(24, Math.round(((item.hPct ?? 12) / 100) * imgH));
      const rx = Math.max(3, Math.min(imgW - rw - 3, Math.round((item.xPct / 100) * imgW)));
      const ry = Math.max(3, Math.min(imgH - rh - 3, Math.round((item.yPct / 100) * imgH)));
      const radius = Math.max(6, Math.round(strokeW * 2));
      elements.push(
        `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="${radius}" fill="${palette.fill}" stroke="rgba(0,0,0,0.65)" stroke-width="${strokeW + 3}" />`,
        `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="${radius}" fill="none" stroke="${palette.stroke}" stroke-width="${strokeW}" />`,
      );
      anchorX = Math.round(rx + rw / 2);
      anchorTopY = ry;
      anchorBottomY = ry + rh;
    } else if (item.shape === "arrow") {
      const x1 = clampX((item.xPct / 100) * imgW);
      const y1 = clampY((item.yPct / 100) * imgH);
      const x2 = clampX(((item.toXPct ?? Math.min(95, item.xPct + 10)) / 100) * imgW);
      const y2 = clampY(((item.toYPct ?? Math.min(95, item.yPct + 10)) / 100) * imgH);
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(14, strokeW * 3.8);
      const hx1 = Math.round(x2 - headLen * Math.cos(angle - Math.PI / 6));
      const hy1 = Math.round(y2 - headLen * Math.sin(angle - Math.PI / 6));
      const hx2 = Math.round(x2 - headLen * Math.cos(angle + Math.PI / 6));
      const hy2 = Math.round(y2 - headLen * Math.sin(angle + Math.PI / 6));
      elements.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="rgba(0,0,0,0.65)" stroke-width="${strokeW + 3}" stroke-linecap="round" />`,
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${palette.stroke}" stroke-width="${strokeW}" stroke-linecap="round" />`,
        `<polygon points="${x2},${y2} ${hx1},${hy1} ${hx2},${hy2}" fill="${palette.stroke}" stroke="rgba(0,0,0,0.65)" stroke-width="1.5" />`,
      );
      anchorX = x1;
      anchorTopY = y1;
      anchorBottomY = y1 + 10;
    } else {
      const cx = clampX((item.xPct / 100) * imgW);
      const cy = clampY((item.yPct / 100) * imgH);
      const rx = Math.max(18, Math.round(((item.wPct ?? 12) / 200) * imgW));
      const ry = Math.max(18, Math.round(((item.hPct ?? item.wPct ?? 12) / 200) * imgH));
      elements.push(
        `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${palette.fill}" stroke="rgba(0,0,0,0.65)" stroke-width="${strokeW + 3}" />`,
        `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="none" stroke="${palette.stroke}" stroke-width="${strokeW}" />`,
      );
      anchorX = cx;
      anchorTopY = Math.max(4, cy - ry);
      anchorBottomY = Math.min(imgH - 4, cy + ry);
    }

    const labelText = `#${num} ${item.label.trim()}`;
    const safeLabel = sanitizeSvgLabel(labelText, 40);
    const approxCharW = fontSize * 0.6;
    const badgeW = Math.min(
      imgW - 8,
      Math.max(Math.round(fontSize * 2.4), Math.round(labelText.length * approxCharW + padX * 2 + 8)),
    );
    const bx = Math.max(4, Math.min(imgW - badgeW - 4, Math.round(anchorX - badgeW / 2)));

    let by = anchorTopY - badgeH - 6;
    if (by < 4) {
      by = Math.min(imgH - badgeH - 4, anchorBottomY + 6);
    }
    let candidate: PlacedBox = { x1: bx, y1: by, x2: bx + badgeW, y2: by + badgeH };
    if (overlapsAny(candidate)) {
      const below = Math.min(imgH - badgeH - 4, anchorBottomY + 6);
      const shiftedUp = by - badgeH - 4;
      const tryBelow: PlacedBox = { x1: bx, y1: below, x2: bx + badgeW, y2: below + badgeH };
      const tryUp: PlacedBox = { x1: bx, y1: shiftedUp, x2: bx + badgeW, y2: shiftedUp + badgeH };
      if (!overlapsAny(tryBelow)) {
        by = below;
        candidate = tryBelow;
      } else if (shiftedUp >= 4 && !overlapsAny(tryUp)) {
        by = shiftedUp;
        candidate = tryUp;
      }
    }
    placedBadges.push(candidate);

    const textY = Math.round(by + badgeH * 0.72);
    elements.push(
      `<rect x="${bx}" y="${by}" width="${badgeW}" height="${badgeH}" rx="${Math.round(badgeH * 0.25)}" fill="rgba(15,23,42,0.9)" stroke="${palette.stroke}" stroke-width="2" />`,
      `<text x="${bx + Math.round(badgeW / 2)}" y="${textY}" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#ffffff">${safeLabel}</text>`,
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${imgW}" height="${imgH}" viewBox="0 0 ${imgW} ${imgH}">${elements.join("")}</svg>`;
}

/**
 * Composites crisp vector callouts (circles, rectangles, arrows, numbered badges) directly
 * onto the EXIF-normalized original image (`0` generative distortion, `<200ms` local).
 */
export async function annotateImageToSandbox(
  sandbox: SandboxFs,
  sourceAbsPath: string,
  annotations: readonly ImageAnnotationItem[],
): Promise<AnnotatedDiagramOutput> {
  const normalized = await sharp(sourceAbsPath)
    .rotate()
    .removeAlpha()
    .toColorspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });

  const imgW = normalized.info.width;
  const imgH = normalized.info.height;
  const svg = buildImageAnnotationSvg(imgW, imgH, annotations);

  const outputsDir = path.resolve(sandbox.rootDir, "outputs");
  await fs.mkdir(outputsDir, { recursive: true });
  const filename = `annotated-img-${Date.now()}-${Math.random().toString(16).slice(2, 6)}.jpg`;
  const relativePath = `outputs/${filename}`;
  const absolutePath = path.resolve(sandbox.rootDir, relativePath);

  const buf = await sharp(normalized.data, {
    raw: { width: imgW, height: imgH, channels: 3 },
  })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .jpeg({ quality: 92 })
    .toBuffer();

  await fs.writeFile(absolutePath, buf);

  return {
    relativePath,
    absolutePath,
    width: imgW,
    height: imgH,
    bytes: buf.byteLength,
    annotationCount: annotations.length,
  };
}
