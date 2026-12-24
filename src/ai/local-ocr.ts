import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface OcrImageInput {
  data?: Buffer | Uint8Array | string | undefined;
  mimeType?: string | undefined;
  filePath?: string | undefined;
}

const MAX_OCR_CHARS = 1800;
const OCR_TIMEOUT_MS = 12_000;

function extFromMime(mimeType?: string): string {
  if (!mimeType) return ".jpg";
  if (mimeType.includes("png")) return ".png";
  if (mimeType.includes("webp")) return ".webp";
  return ".jpg";
}

function toBuffer(raw: OcrImageInput["data"]): Buffer | null {
  if (!raw) return null;
  if (Buffer.isBuffer(raw)) return raw;
  if (raw instanceof Uint8Array) return Buffer.from(raw);
  if (typeof raw === "string") {
    const cleaned = raw.replace(/^data:image\/[^;]+;base64,/i, "").trim();
    if (!cleaned) return null;
    try {
      return Buffer.from(cleaned, "base64");
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Runs local offline Tesseract OCR (`vie+eng`) on a single image.
 * Returns empty string gracefully if Tesseract is unavailable or image has no readable text.
 */
export async function runLocalOcrOnImage(input: OcrImageInput): Promise<string> {
  let tempPath: string | null = null;
  let targetPath = input.filePath ?? "";

  try {
    if (!targetPath) {
      const buf = toBuffer(input.data);
      if (!buf || buf.length < 32) return "";
      tempPath = path.join(
        os.tmpdir(),
        `agent-os-ocr-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${extFromMime(input.mimeType)}`,
      );
      await fs.writeFile(tempPath, buf);
      targetPath = tempPath;
    }

    const { stdout } = await execFileAsync(
      "tesseract",
      [targetPath, "stdout", "-l", "vie+eng", "--oem", "1", "--psm", "6"],
      { timeout: OCR_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 },
    );
    const cleaned = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .join("\n")
      .trim();

    if (cleaned.length < 4) return "";
    return cleaned.length > MAX_OCR_CHARS
      ? `${cleaned.slice(0, MAX_OCR_CHARS).trimEnd()}…`
      : cleaned;
  } catch {
    return "";
  } finally {
    if (tempPath) {
      await fs.unlink(tempPath).catch(() => {});
    }
  }
}

export async function extractTextFromImages(
  images: ReadonlyArray<OcrImageInput>,
  maxImages = 2,
): Promise<string> {
  const results: string[] = [];
  for (let i = 0; i < Math.min(images.length, maxImages); i += 1) {
    const img = images[i];
    if (!img) continue;
    const text = await runLocalOcrOnImage(img);
    if (text) {
      results.push(images.length > 1 ? `[Ảnh ${i + 1}]\n${text}` : text);
    }
  }
  return results.join("\n\n");
}
