import sharp from "sharp";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { AiImageInput } from "./generation-context.js";

export async function prepareImageInput(sandbox: SandboxFs, relativePath: string, artifactId = relativePath): Promise<AiImageInput> {
  const source = await sandbox.resolveReadableImage(relativePath);
  const { data, info } = await sharp(source.absolutePath, { limitInputPixels: 40_000_000 })
    .rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 85 }).toBuffer({ resolveWithObject: true });
  return { artifactId, relativePath: source.relativePath, mimeType: "image/jpeg", base64: data.toString("base64"), width: info.width, height: info.height };
}
