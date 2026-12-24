import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

export interface SandboxEntry {
  name: string;
  relativePath: string;
  type: "file" | "dir";
  size: number;
}

export interface ReadableMediaInfo {
  absolutePath: string;
  relativePath: string;
  size: number;
}

export type ReadableImageInfo = ReadableMediaInfo;

const ALLOWED_IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
const ALLOWED_VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"]);
const MAX_TELEGRAM_PHOTO_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_TELEGRAM_MEDIA_BYTES = 50 * 1024 * 1024; // 50 MB Telegram Bot API upload limit

export class SandboxError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SandboxError";
    this.code = code;
  }
}

function normalizeForComparison(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isSubPath(rootPath: string, candidatePath: string): boolean {
  const normRoot = normalizeForComparison(rootPath);
  const normCandidate = normalizeForComparison(candidatePath);
  const relative = path.relative(normRoot, normCandidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export class SandboxFs {
  private readonly rawRootDir: string;
  private readonly maxTextFileBytes: number;
  private canonicalRoot: string | null = null;

  constructor(rootDir: string, maxTextFileBytes = 524_288) {
    this.rawRootDir = path.resolve(rootDir);
    this.maxTextFileBytes = maxTextFileBytes;
  }

  public get rootDir(): string {
    return this.canonicalRoot ?? this.rawRootDir;
  }

  public async ensureRoot(): Promise<string> {
    if (this.canonicalRoot) {
      return this.canonicalRoot;
    }
    await fs.mkdir(this.rawRootDir, { recursive: true });
    this.canonicalRoot = await fs.realpath(this.rawRootDir);
    return this.canonicalRoot;
  }

  /**
   * Resolves a user-supplied relative path safely inside SANDBOX_ROOT.
   * Blocks null bytes, UNC/drive escapes, `..` traversal, and symlink escapes.
   */
  public async resolveSafePath(userPath: string): Promise<string> {
    const root = await this.ensureRoot();
    const cleaned = userPath.trim();

    if (cleaned.includes("\0")) {
      throw new SandboxError("INVALID_PATH", "Đường dẫn chứa ký tự không hợp lệ.");
    }

    if (cleaned === "" || cleaned === "." || cleaned === "/" || cleaned === "\\") {
      return root;
    }

    // Disallow absolute paths, Windows drive prefixes (C:), and UNC paths (\\server\share)
    if (path.isAbsolute(cleaned) || /^[a-zA-Z]:/.test(cleaned) || cleaned.startsWith("\\\\")) {
      throw new SandboxError(
        "OUTSIDE_SANDBOX",
        "Chỉ chấp nhận đường dẫn tương đối bên trong thư mục được chỉ định.",
      );
    }

    const candidate = path.resolve(root, cleaned);
    if (!isSubPath(root, candidate)) {
      throw new SandboxError(
        "OUTSIDE_SANDBOX",
        "Truy cập bị từ chối: đường dẫn vượt ra ngoài thư mục sandbox.",
      );
    }

    await this.resolveCanonicalPath(candidate);
    return candidate;
  }

  private async resolveCanonicalPath(candidate: string): Promise<string> {
    const root = await this.ensureRoot();
    // Walk upwards until an existing filesystem node is found, then realpath-check it
    // to block symlinks/junctions pointing outside SANDBOX_ROOT.
    let probe = candidate;
    while (true) {
      try {
        const realProbe = await fs.realpath(probe);
        if (!isSubPath(root, realProbe)) {
          throw new SandboxError(
            "SYMLINK_ESCAPE",
            "Truy cập bị từ chối: symlink/junction trỏ ra ngoài thư mục sandbox.",
          );
        }
        return path.resolve(realProbe, path.relative(probe, candidate));
      } catch (err) {
        if (err instanceof SandboxError) {
          throw err;
        }
        const nodeErr = err as NodeJS.ErrnoException;
        if (nodeErr.code !== "ENOENT") {
          throw err;
        }
        const parent = path.dirname(probe);
        if (parent === probe) {
          throw err;
        }
        probe = parent;
      }
    }

  }

  public toRelative(absolutePath: string): string {
    const root = this.rootDir;
    const rel = path.relative(root, absolutePath);
    return rel === "" ? "." : rel.replaceAll("\\", "/");
  }

  /**
   * Returns true if the resolved relative path points at or inside `.bot/` internal metadata.
   */
  public async isInternalPath(relPath: string): Promise<boolean> {
    const target = await this.resolveSafePath(relPath);
    const internalRoot = path.join(this.rootDir, ".bot");
    if (isSubPath(internalRoot, target)) return true;
    // Resolve both ends: .bot itself may be a junction to another in-root directory.
    const canonicalInternalRoot = await this.resolveCanonicalPath(internalRoot);
    const canonicalTarget = await this.resolveCanonicalPath(target);
    return isSubPath(canonicalInternalRoot, canonicalTarget);
  }

  /**
   * Blocks user/AI commands from directly reading, listing, or mutating internal `.bot/` files
   * (prevents cross-group data access, audit tampering, and session/db exposure).
   */
  public async assertNotInternalPath(relPath: string): Promise<void> {
    if (await this.isInternalPath(relPath)) {
      throw new SandboxError(
        "INTERNAL_PATH_BLOCKED",
        "Truy cập bị từ chối: không được phép đọc/ghi trực tiếp thư mục nội bộ hệ thống.",
      );
    }
  }

  public async listDir(
    relPath = ".",
    options: { includeHidden?: boolean; maxEntries?: number; excludeInternal?: boolean } = {},
  ): Promise<SandboxEntry[]> {
    if (options.excludeInternal) await this.assertNotInternalPath(relPath);
    const target = await this.resolveSafePath(relPath);
    const stat = await fs.stat(target);
    if (!stat.isDirectory()) {
      throw new SandboxError("NOT_A_DIRECTORY", `"${relPath}" không phải là thư mục.`);
    }

    const entries = await fs.readdir(target, { withFileTypes: true });
    const includeHidden = options.includeHidden ?? false;
    const maxEntries = options.maxEntries ?? 100;
    const items: SandboxEntry[] = [];

    for (const entry of entries) {
      if (!includeHidden && entry.name.startsWith(".")) {
        continue;
      }
      const entryPath = path.join(target, entry.name);
      // Verify entry isn't a symlink escaping root
      try {
        if (options.excludeInternal && await this.isInternalPath(this.toRelative(entryPath))) continue;
        const realEntry = await fs.realpath(entryPath);
        if (!isSubPath(this.rootDir, realEntry)) {
          continue;
        }
        const entryStat = await fs.stat(realEntry);
        items.push({
          name: entry.name,
          relativePath: this.toRelative(entryPath),
          type: entryStat.isDirectory() ? "dir" : "file",
          size: entryStat.isDirectory() ? 0 : entryStat.size,
        });
      } catch {
        // Skip broken symlinks safely
        continue;
      }
      if (items.length >= maxEntries) {
        break;
      }
    }

    items.sort((a, b) => {
      if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return items;
  }

  public async readTextFile(relPath: string): Promise<string> {
    const target = await this.resolveSafePath(relPath);
    const stat = await fs.stat(target);
    if (!stat.isFile()) {
      throw new SandboxError("NOT_A_FILE", `"${relPath}" không phải là file.`);
    }
    if (stat.size > this.maxTextFileBytes) {
      throw new SandboxError(
        "FILE_TOO_LARGE",
        `File quá lớn (${stat.size} bytes, giới hạn ${this.maxTextFileBytes} bytes).`,
      );
    }
    return fs.readFile(target, "utf8");
  }

  public async writeTextFile(relPath: string, content: string): Promise<string> {
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > this.maxTextFileBytes) {
      throw new SandboxError(
        "FILE_TOO_LARGE",
        `Nội dung vượt quá giới hạn (${bytes} bytes > ${this.maxTextFileBytes} bytes).`,
      );
    }
    const target = await this.resolveSafePath(relPath);
    const parentDir = path.dirname(target);
    await fs.mkdir(parentDir, { recursive: true });

    // Re-verify parent directory canonical location after mkdir
    const root = await this.ensureRoot();
    const realParent = await fs.realpath(parentDir);
    if (!isSubPath(root, realParent)) {
      throw new SandboxError("SYMLINK_ESCAPE", "Thư mục đích trỏ ra ngoài sandbox.");
    }

    const tempPath = `${target}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    await fs.writeFile(tempPath, content, "utf8");
    try {
      await fs.rename(tempPath, target);
    } catch {
      await fs.writeFile(target, content, "utf8");
      await fs.rm(tempPath, { force: true });
    }
    return this.toRelative(target);
  }

  public async appendTextFile(relPath: string, content: string): Promise<void> {
    const target = await this.resolveSafePath(relPath);
    const parentDir = path.dirname(target);
    await fs.mkdir(parentDir, { recursive: true });
    const root = await this.ensureRoot();
    const realParent = await fs.realpath(parentDir);
    if (!isSubPath(root, realParent)) {
      throw new SandboxError("SYMLINK_ESCAPE", "Thư mục đích trỏ ra ngoài sandbox.");
    }
    await fs.appendFile(target, content, "utf8");
  }

  public async writeBinaryFile(
    relPath: string,
    data: Buffer,
    maxBytes = MAX_TELEGRAM_PHOTO_BYTES,
  ): Promise<string> {
    if (data.byteLength > maxBytes) {
      throw new SandboxError(
        "FILE_TOO_LARGE",
        `File nhị phân quá lớn (${data.byteLength} bytes > ${maxBytes} bytes).`,
      );
    }
    const target = await this.resolveSafePath(relPath);
    const parentDir = path.dirname(target);
    await fs.mkdir(parentDir, { recursive: true });
    const root = await this.ensureRoot();
    const realParent = await fs.realpath(parentDir);
    if (!isSubPath(root, realParent)) {
      throw new SandboxError("SYMLINK_ESCAPE", "Thư mục đích trỏ ra ngoài sandbox.");
    }
    await fs.writeFile(target, data);
    return this.toRelative(target);
  }

  public async makeDir(relPath: string): Promise<string> {
    const target = await this.resolveSafePath(relPath);
    await fs.mkdir(target, { recursive: true });
    return this.toRelative(target);
  }

  public async exists(relPath: string): Promise<boolean> {
    try {
      const target = await this.resolveSafePath(relPath);
      await fs.access(target);
      return true;
    } catch {
      return false;
    }
  }

  public async resolveReadableImage(
    relPath: string,
    maxBytes = MAX_TELEGRAM_PHOTO_BYTES,
    options: { allowInternalDotBot?: boolean } = {},
  ): Promise<ReadableImageInfo> {
    return this.resolveReadableMedia(relPath, {
      allowedExtensions: ALLOWED_IMAGE_EXTENSIONS,
      kindLabel: "ảnh",
      maxBytes,
      allowInternalDotBot: options.allowInternalDotBot ?? false,
    });
  }

  public async resolveReadableVideo(
    relPath: string,
    maxBytes = MAX_TELEGRAM_MEDIA_BYTES,
    options: { allowInternalDotBot?: boolean } = {},
  ): Promise<ReadableMediaInfo> {
    return this.resolveReadableMedia(relPath, {
      allowedExtensions: ALLOWED_VIDEO_EXTENSIONS,
      kindLabel: "video",
      maxBytes,
      allowInternalDotBot: options.allowInternalDotBot ?? false,
    });
  }

  public async resolveReadableFile(
    relPath: string,
    maxBytes = MAX_TELEGRAM_MEDIA_BYTES,
    options: { allowInternalDotBot?: boolean } = {},
  ): Promise<ReadableMediaInfo> {
    return this.resolveReadableMedia(relPath, {
      allowedExtensions: null,
      kindLabel: "file",
      maxBytes,
      allowInternalDotBot: options.allowInternalDotBot ?? false,
    });
  }

  private async resolveReadableMedia(
    relPath: string,
    opts: {
      allowedExtensions: Set<string> | null;
      kindLabel: string;
      maxBytes: number;
      allowInternalDotBot: boolean;
    },
  ): Promise<ReadableMediaInfo> {
    const target = await this.resolveSafePath(relPath);
    const relative = this.toRelative(target);
    if (!opts.allowInternalDotBot && await this.isInternalPath(relPath)) {
      throw new SandboxError(
        "INTERNAL_PATH_BLOCKED",
        "Không được phép chia sẻ file nội bộ trong thư mục .bot/.",
      );
    }

    if (opts.allowedExtensions) {
      const ext = path.extname(target).toLowerCase();
      if (!opts.allowedExtensions.has(ext)) {
        const list = [...opts.allowedExtensions].join(", ");
        throw new SandboxError(
          "INVALID_MEDIA_TYPE",
          `Định dạng ${opts.kindLabel} "${ext || "(không có đuôi)"}" không được hỗ trợ. Chỉ chấp nhận: ${list}.`,
        );
      }
    }

    const stat = await fs.stat(target);
    if (!stat.isFile()) {
      throw new SandboxError("NOT_A_FILE", `"${relPath}" không phải là file.`);
    }
    if (stat.size === 0) {
      throw new SandboxError("EMPTY_FILE", `File "${relPath}" bị rỗng.`);
    }
    if (stat.size > opts.maxBytes) {
      throw new SandboxError(
        "FILE_TOO_LARGE",
        `File ${opts.kindLabel} quá lớn (${(stat.size / (1024 * 1024)).toFixed(2)} MB, giới hạn ${(opts.maxBytes / (1024 * 1024)).toFixed(0)} MB).`,
      );
    }
    return {
      absolutePath: target,
      relativePath: relative,
      size: stat.size,
    };
  }
}
