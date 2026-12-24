import type { SandboxFs } from "../security/sandbox-fs.js";

export type SavedMediaKind = "sticker" | "gif" | "meme";

export interface SavedMediaItem {
  id: string;
  kind: SavedMediaKind;
  telegramFileId: string;
  /** Whether telegramFileId is an animation, photo, or sticker when kind === "meme" */
  mediaType?: "sticker" | "animation" | "photo" | undefined;
  emoji?: string | undefined;
  setName?: string | undefined;
  tags: string[];
  addedBy: string;
  addedAt: string;
  explicit?: boolean | undefined;
}

export interface GroupMediaLibrary {
  chatId: number;
  stickerPacks: string[];
  items: SavedMediaItem[];
  updatedAt: string;
}

const MAX_ITEMS_PER_GROUP = 250;
const MAX_PACKS_PER_GROUP = 20;
const PACK_NAME_REGEX = /^[a-zA-Z0-9_]{2,64}$/;

function stripAccents(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function normalizeTag(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").slice(0, 60);
}

function tokenize(input: string): string[] {
  return stripAccents(input)
    .toLowerCase()
    .split(/[\s,.;:!?()[\]"'~|/\\-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

function mediaLibraryPath(chatId: number): string {
  if (!Number.isSafeInteger(chatId)) {
    throw new Error(`Invalid Telegram chatId: ${chatId}`);
  }
  const safeId = String(chatId).replace("-", "m");
  return `.bot/groups/${safeId}/MEDIA_LIBRARY.json`;
}

export class MediaLibraryStore {
  private readonly sandbox: SandboxFs;
  private readonly defaultStickerPacks: string[];
  private readonly cache = new Map<number, GroupMediaLibrary>();
  private writeChain: Promise<void> = Promise.resolve();

  constructor(sandbox: SandboxFs, defaultStickerPacks: string[] = ["HotCherry", "UtyaDuck", "AnimatedEmojies"]) {
    this.sandbox = sandbox;
    this.defaultStickerPacks = defaultStickerPacks
      .map((p) => p.trim())
      .filter((p) => PACK_NAME_REGEX.test(p));
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(task, task);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async load(chatId: number): Promise<GroupMediaLibrary> {
    const cached = this.cache.get(chatId);
    if (cached) return cached;

    const rel = mediaLibraryPath(chatId);
    if (!(await this.sandbox.exists(rel))) {
      const empty: GroupMediaLibrary = {
        chatId,
        stickerPacks: [],
        items: [],
        updatedAt: new Date().toISOString(),
      };
      this.cache.set(chatId, empty);
      return empty;
    }

    try {
      const raw = await this.sandbox.readTextFile(rel);
      const parsed = JSON.parse(raw) as Partial<GroupMediaLibrary>;
      const lib: GroupMediaLibrary = {
        chatId,
        stickerPacks: Array.isArray(parsed.stickerPacks)
          ? parsed.stickerPacks.filter((p): p is string => typeof p === "string" && PACK_NAME_REGEX.test(p))
          : [],
        items: Array.isArray(parsed.items)
          ? parsed.items.filter(
              (item): item is SavedMediaItem =>
                Boolean(item) &&
                typeof item.id === "string" &&
                typeof item.telegramFileId === "string" &&
                (item.kind === "sticker" || item.kind === "gif" || item.kind === "meme") &&
                Array.isArray(item.tags),
            )
          : [],
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      };
      this.cache.set(chatId, lib);
      return lib;
    } catch {
      const fallback: GroupMediaLibrary = {
        chatId,
        stickerPacks: [],
        items: [],
        updatedAt: new Date().toISOString(),
      };
      this.cache.set(chatId, fallback);
      return fallback;
    }
  }

  private async save(lib: GroupMediaLibrary): Promise<void> {
    lib.updatedAt = new Date().toISOString();
    this.cache.set(lib.chatId, lib);
    await this.sandbox.writeTextFile(mediaLibraryPath(lib.chatId), `${JSON.stringify(lib, null, 2)}\n`);
  }

  public async saveMedia(
    chatId: number,
    input: {
      id: string;
      kind: SavedMediaKind;
      telegramFileId: string;
      mediaType?: "sticker" | "animation" | "photo" | undefined;
      emoji?: string | undefined;
      setName?: string | undefined;
      tags?: string[] | undefined;
      addedBy: string;
      explicit?: boolean | undefined;
    },
  ): Promise<SavedMediaItem> {
    return this.enqueue(async () => {
      const lib = await this.load(chatId);
      const incomingTags = (input.tags ?? [])
        .map(normalizeTag)
        .filter((t) => t.length > 0)
        .slice(0, 12);

      const existingIdx = lib.items.findIndex(
        (it) => it.id === input.id && it.kind === input.kind,
      );

      let savedItem: SavedMediaItem;
      if (existingIdx >= 0) {
        const existing = lib.items[existingIdx]!;
        const mergedTags = Array.from(new Set([...existing.tags, ...incomingTags])).slice(0, 20);
        savedItem = {
          ...existing,
          telegramFileId: input.telegramFileId,
          ...(input.mediaType ? { mediaType: input.mediaType } : {}),
          ...(input.emoji ? { emoji: input.emoji } : {}),
          ...(input.setName ? { setName: input.setName } : {}),
          tags: mergedTags,
          explicit: Boolean(existing.explicit || input.explicit),
          addedAt: new Date().toISOString(),
        };
        lib.items[existingIdx] = savedItem;
      } else {
        savedItem = {
          id: input.id,
          kind: input.kind,
          telegramFileId: input.telegramFileId,
          ...(input.mediaType ? { mediaType: input.mediaType } : {}),
          ...(input.emoji ? { emoji: input.emoji } : {}),
          ...(input.setName ? { setName: input.setName } : {}),
          tags: incomingTags,
          addedBy: input.addedBy,
          addedAt: new Date().toISOString(),
          ...(input.explicit ? { explicit: true } : {}),
        };
        lib.items.push(savedItem);

        // Auto-register sticker pack when a member shares a sticker from a pack
        if (
          input.kind === "sticker" &&
          input.setName &&
          PACK_NAME_REGEX.test(input.setName) &&
          !lib.stickerPacks.includes(input.setName) &&
          lib.stickerPacks.length < MAX_PACKS_PER_GROUP
        ) {
          lib.stickerPacks.push(input.setName);
        }
      }

      // Evict oldest auto-learned items first if over capacity
      if (lib.items.length > MAX_ITEMS_PER_GROUP) {
        const explicitItems = lib.items.filter((i) => i.explicit);
        const autoItems = lib.items.filter((i) => !i.explicit);
        const remainingSlots = Math.max(0, MAX_ITEMS_PER_GROUP - explicitItems.length);
        lib.items = [...explicitItems.slice(-MAX_ITEMS_PER_GROUP), ...autoItems.slice(-remainingSlots)];
      }

      await this.save(lib);
      return savedItem;
    });
  }

  public async addStickerPack(chatId: number, rawPackName: string): Promise<string[]> {
    const cleaned = rawPackName
      .trim()
      .replace(/^https?:\/\/t\.me\/addstickers\//i, "")
      .replace(/\/.*$/, "")
      .trim();

    if (!PACK_NAME_REGEX.test(cleaned)) {
      throw new Error(
        `Tên bộ sticker không hợp lệ ("${rawPackName}"). Hãy nhập tên pack (vd: HotCherry) hoặc link https://t.me/addstickers/<tên_pack>.`,
      );
    }

    return this.enqueue(async () => {
      const lib = await this.load(chatId);
      const filtered = lib.stickerPacks.filter((p) => p.toLowerCase() !== cleaned.toLowerCase());
      lib.stickerPacks = [cleaned, ...filtered].slice(0, MAX_PACKS_PER_GROUP);
      await this.save(lib);
      return [...lib.stickerPacks];
    });
  }

  public async getStickerPacks(chatId: number): Promise<string[]> {
    const lib = await this.load(chatId);
    const seen = new Set<string>();
    const combined: string[] = [];
    for (const pack of [...lib.stickerPacks, ...this.defaultStickerPacks]) {
      const lower = pack.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        combined.push(pack);
      }
    }
    return combined;
  }

  public async findMedia(
    chatId: number,
    kinds: SavedMediaKind | SavedMediaKind[],
    query?: string,
    options?: { allowRandomFallback?: boolean },
  ): Promise<SavedMediaItem | null> {
    const lib = await this.load(chatId);
    const kindList = Array.isArray(kinds) ? kinds : [kinds];
    const candidates = lib.items.filter((item) => kindList.includes(item.kind));
    if (candidates.length === 0) return null;

    const cleanQuery = query?.trim() ?? "";
    if (!cleanQuery) {
      const pool = candidates.filter((c) => c.explicit);
      const source = pool.length > 0 ? pool : candidates;
      return source[Math.floor(Math.random() * source.length)] ?? null;
    }

    const normalizedQuery = stripAccents(cleanQuery).toLowerCase();
    const queryTokens = tokenize(cleanQuery);

    const scored: Array<{ item: SavedMediaItem; score: number }> = [];
    for (const item of candidates) {
      let score = 0;

      if (item.emoji && (cleanQuery.includes(item.emoji) || item.emoji === cleanQuery)) {
        score += 10;
      }

      const normalizedTags = item.tags.map((t) => stripAccents(t).toLowerCase());
      for (const tag of normalizedTags) {
        if (tag === normalizedQuery) {
          score += 12;
        } else if (tag.includes(normalizedQuery) || normalizedQuery.includes(tag)) {
          score += 6;
        }
      }

      const tagTokenSet = new Set(item.tags.flatMap(tokenize));
      for (const qt of queryTokens) {
        if (tagTokenSet.has(qt)) {
          score += 4;
        }
      }

      if (score > 0 && item.explicit) {
        score += 2;
      }

      if (score > 0) {
        scored.push({ item, score });
      }
    }

    if (scored.length > 0) {
      scored.sort((a, b) => b.score - a.score);
      const topScore = scored[0]!.score;
      const topMatches = scored.filter((s) => s.score >= Math.max(1, topScore - 2));
      return topMatches[Math.floor(Math.random() * topMatches.length)]?.item ?? null;
    }

    if (options?.allowRandomFallback) {
      return candidates[Math.floor(Math.random() * candidates.length)] ?? null;
    }

    return null;
  }

  public async getStats(chatId: number): Promise<{
    stickers: number;
    gifs: number;
    memes: number;
    packs: string[];
    sampleTags: string[];
  }> {
    const lib = await this.load(chatId);
    let stickers = 0;
    let gifs = 0;
    let memes = 0;
    const tagSet = new Set<string>();

    for (const item of lib.items) {
      if (item.kind === "sticker") stickers++;
      else if (item.kind === "gif") gifs++;
      else if (item.kind === "meme") memes++;
      for (const tag of item.tags) {
        if (tagSet.size < 25) tagSet.add(tag);
      }
    }

    return {
      stickers,
      gifs,
      memes,
      packs: await this.getStickerPacks(chatId),
      sampleTags: [...tagSet],
    };
  }

  public async formatPromptSummary(chatId: number): Promise<string | undefined> {
    const stats = await this.getStats(chatId);
    const total = stats.stickers + stats.gifs + stats.memes;
    const parts: string[] = [
      `Kho media nhóm: ${stats.stickers} sticker, ${stats.gifs} GIF, ${stats.memes} meme đã lưu.`,
    ];
    if (stats.sampleTags.length > 0) {
      parts.push(`Tags nổi bật: ${stats.sampleTags.slice(0, 15).join(", ")}.`);
    }
    if (stats.packs.length > 0) {
      parts.push(`Bộ sticker sẵn có: ${stats.packs.slice(0, 6).join(", ")}.`);
    }
    return total > 0 || stats.packs.length > 0 ? parts.join(" ") : undefined;
  }
}
