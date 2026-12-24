import { InputFile } from "grammy";
import type { ReactionTypeEmoji } from "grammy/types";
import type { ImageGeneratorService } from "../ai/image-generator.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import { safeExternalFetch } from "../security/safe-fetch.js";
import type { MediaLibraryStore } from "./media-library.js";
import type { TelegramPublishApi } from "./publisher.js";

export type TelegramReactionEmoji = ReactionTypeEmoji["emoji"];
export type TelegramDiceEmoji = "🎲" | "🎯" | "🏀" | "⚽" | "🎳" | "🎰";

export const VALID_REACTION_EMOJIS: ReadonlySet<TelegramReactionEmoji> = new Set<TelegramReactionEmoji>([
  "👍", "👎", "❤", "🔥", "🥰", "👏", "😁", "🤔", "🤯", "😱", "🤬", "😢", "🎉", "🤩", "🤮", "💩",
  "🙏", "👌", "🕊", "🤡", "🥱", "🥴", "😍", "🐳", "❤‍🔥", "🌚", "🌭", "💯", "🤣", "⚡", "🍌", "🏆",
  "💔", "🤨", "😐", "🍓", "🍾", "💋", "🖕", "😈", "😴", "😭", "🤓", "👻", "👨‍💻", "👀", "🎃", "🙈",
  "😇", "😨", "🤝", "✍", "🤗", "🫡", "🎅", "🎄", "☃", "💅", "🤪", "🗿", "🆒", "💘", "🙉", "🦄",
  "😘", "💊", "🙊", "😎", "👾", "🤷‍♂", "🤷", "🤷‍♀", "😡",
]);

const REACTION_ALIAS_MAP: Record<string, TelegramReactionEmoji> = {
  "😂": "🤣",
  "😆": "🤣",
  "😅": "😁",
  "❤️": "❤",
  "♥": "❤",
  "♥️": "❤",
  "❤️‍🔥": "❤‍🔥",
  "💀": "🗿",
  "☠️": "🗿",
  "🙄": "🤨",
  "😏": "🌚",
  "🤦": "🤷",
  "🤦‍♂️": "🤷‍♂",
  "🤦‍♀️": "🤷‍♀",
  "🤷‍♂️": "🤷‍♂",
  "🤷‍♀️": "🤷‍♀",
  "✍️": "✍",
  "☃️": "☃",
  "🕊️": "🕊",
  "💪": "🔥",
  "✅": "👍",
  "❌": "👎",
  "🥹": "🥰",
  "🥺": "😢",
  "😤": "🤬",
  "😮": "😱",
  "😳": "😱",
  "🫶": "❤",
  "🙏🏻": "🙏",
  "👍🏻": "👍",
  "👏🏻": "👏",
  "🤐": "🙊",
  "🤫": "🙊",
  "😶": "🙊",
  "😶‍🌫️": "🙊",
};

const MOOD_EMOJI_MAP: Array<{ keywords: string[]; emojis: string[] }> = [
  {
    keywords: ["cuoi", "haha", "kaka", "lol", "lmao", "funny", "laugh", "hai", "mac cuoi", "troll"],
    emojis: ["🤣", "😂", "😁", "😆", "🤪", "🤡"],
  },
  {
    keywords: ["chay", "dinh", "ngon", "xin", "fire", "lit", "hype", "cool", "ngau", "chat", "pro"],
    emojis: ["🔥", "😎", "🤩", "💯", "⚡", "👏"],
  },
  {
    keywords: ["ca khia", "khia", "deu", "ngao", "xam", "luon", "ao", "smirk", "sus", "side eye"],
    emojis: ["🌚", "🤡", "🗿", "😈", "🤨", "👀"],
  },
  {
    keywords: ["soc", "omg", "wtf", "shock", "toang", "chet", "bug", "deadline", "kinh", "vai"],
    emojis: ["🤯", "😱", "👀", "😨", "🗿", "👻"],
  },
  {
    keywords: ["buon", "khoc", "sad", "cry", "met", "chan", "dau", "xiu", "tui"],
    emojis: ["😢", "😭", "💔", "🥱", "😴", "🤗"],
  },
  {
    keywords: ["gian", "cay", "tuc", "angry", "mad", "chui", "cuc suc"],
    emojis: ["🤬", "😡", "😈", "👎", "🖕"],
  },
  {
    keywords: ["yeu", "iu", "love", "tim", "cam on", "thanks", "thank", "cute", "xinh", "dep"],
    emojis: ["❤", "❤️", "🥰", "😍", "😘", "💘", "🙏"],
  },
  {
    keywords: ["chuc mung", "party", "celebrate", "win", "thang", "done", "xong", "tuyet"],
    emojis: ["🎉", "🏆", "🍾", "👏", "🥳", "🫡"],
  },
  {
    keywords: ["nghi", "think", "hoi", "la", "what", "sao", "hmm"],
    emojis: ["🤔", "🤨", "🤓", "👀", "🤷"],
  },
  {
    keywords: ["ok", "oke", "chuan", "dong y", "yes", "agree", "chot"],
    emojis: ["👍", "👌", "🫡", "🤝", "💯"],
  },
];

const ORGANIC_REACTION_RULES: Array<{
  pattern: RegExp;
  emojis: TelegramReactionEmoji[];
}> = [
  {
    pattern: /(?:haha+|hihi+|hehe+|kaka+|lmao|rofl|=\]\]|:\)\)|cười\s*(?:xỉu|chết|ỉa|vỡ|bò)|hài\s*(?:vãi|vl|vcl|quá))/i,
    emojis: ["🤣", "😁", "🤡"],
  },
  {
    pattern: /(?:chúc\s*mừng|thành\s*công|deploy\s*(?:xong|ok|done)|lên\s*sóng|trúng\s*(?:giải|thưởng)|pass\s*rồi|quá\s*đỉnh|đỉnh\s*(?:vãi|vl|chóp|thật))/i,
    emojis: ["🔥", "🎉", "👏", "🏆"],
  },
  {
    pattern: /(?:toang\s*rồi|chết\s*(?:mẹ|rồi|dở)|vỡ\s*mồm|sập\s*(?:rồi|server|prod)|drama|có\s*biến|hóng\s*biến|deadline\s*(?:dí|sát|gấp)|bug\s*(?:nặng|lạ|prod))/i,
    emojis: ["👀", "🤯", "😱", "🗿"],
  },
  {
    pattern: /(?:cà\s*khịa|ngáo\s*đá|xàm\s*(?:vl|vãi|quá)|gáy\s*(?:to|sớm)|ảo\s*(?:ma|thật|tưởng)|lươn\s*(?:lẹo|quá))/i,
    emojis: ["🤡", "🌚", "🗿"],
  },
  {
    pattern: /(?:cảm\s*ơn|thank(?:s|\s+you)|tuyệt\s*vời|quá\s*xịn|quá\s*ngon|đẹp\s*(?:vãi|quá|thật|xỉu))/i,
    emojis: ["❤", "🔥", "👏", "🥰"],
  },
  {
    pattern: /(?:buồn\s*(?:quá|vãi|thật)|mệt\s*(?:mỏi|quá|vãi)|chán\s*(?:đời|quá|vãi)|khóc\s*(?:mất|rồi)|stress\s*quá)/i,
    emojis: ["😢", "🤗", "💔"],
  },
  {
    pattern: /(?:code\s*(?:đêm|xuyên)|fix\s*bug|refactor|commit|push\s*prod|docker|kubernetes)/i,
    emojis: ["👨‍💻", "🔥", "🫡"],
  },
];

function stripAccents(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

/**
 * Normalizes any emoji or mood string into a valid Telegram Bot API reaction emoji.
 */
export function normalizeReactionEmoji(raw: string): TelegramReactionEmoji {
  const trimmed = raw.trim();
  if (!trimmed) return "👍";

  if (VALID_REACTION_EMOJIS.has(trimmed as TelegramReactionEmoji)) {
    return trimmed as TelegramReactionEmoji;
  }

  const mapped = REACTION_ALIAS_MAP[trimmed];
  if (mapped) return mapped;

  // Strip variation selector-16 and check again
  const withoutVs16 = trimmed.replace(/\uFE0F/g, "");
  if (VALID_REACTION_EMOJIS.has(withoutVs16 as TelegramReactionEmoji)) {
    return withoutVs16 as TelegramReactionEmoji;
  }

  // Match mood keyword (Vietnamese/English)
  const lower = stripAccents(trimmed).toLowerCase();
  for (const bucket of MOOD_EMOJI_MAP) {
    if (bucket.keywords.some((kw) => lower.includes(kw))) {
      for (const candidate of bucket.emojis) {
        if (VALID_REACTION_EMOJIS.has(candidate as TelegramReactionEmoji)) {
          return candidate as TelegramReactionEmoji;
        }
        const alias = REACTION_ALIAS_MAP[candidate];
        if (alias) return alias;
      }
    }
  }

  return "👍";
}

function moodToTargetEmojis(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const lower = stripAccents(trimmed).toLowerCase();
  const matched: string[] = [];

  for (const bucket of MOOD_EMOJI_MAP) {
    if (bucket.keywords.some((kw) => lower.includes(kw)) || bucket.emojis.some((e) => trimmed.includes(e))) {
      matched.push(...bucket.emojis);
    }
  }

  return Array.from(new Set(matched));
}

export interface ExpressionServiceOptions {
  reactionCooldownMs?: number | undefined;
  giphyApiKey?: string | undefined;
  tenorApiKey?: string | undefined;
}

interface CachedStickerSet {
  fetchedAt: number;
  stickers: Array<{ fileId: string; emoji?: string | undefined }>;
}

const STICKER_SET_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export class ExpressionService {
  private readonly sandbox: SandboxFs;
  private readonly mediaLibrary: MediaLibraryStore;
  private readonly imageGenerator: ImageGeneratorService | undefined;
  private readonly reactionCooldownMs: number;
  private readonly giphyApiKey: string | undefined;
  private readonly tenorApiKey: string | undefined;
  private readonly lastOrganicReactionAt = new Map<number, number>();
  private readonly stickerSetCache = new Map<string, CachedStickerSet>();

  constructor(
    sandbox: SandboxFs,
    mediaLibrary: MediaLibraryStore,
    imageGenerator?: ImageGeneratorService,
    options?: ExpressionServiceOptions,
  ) {
    this.sandbox = sandbox;
    this.mediaLibrary = mediaLibrary;
    this.imageGenerator = imageGenerator;
    this.reactionCooldownMs = options?.reactionCooldownMs ?? 45_000;
    this.giphyApiKey = options?.giphyApiKey?.trim() || undefined;
    this.tenorApiKey = options?.tenorApiKey?.trim() || undefined;
  }

  /**
   * Reacts to a specific Telegram message with a validated reaction emoji.
   * Returns the actual emoji sent, or null if Telegram rejected the reaction.
   */
  public async reactToMessage(
    api: TelegramPublishApi,
    chatId: number,
    messageId: number,
    rawEmoji: string,
  ): Promise<TelegramReactionEmoji | null> {
    if (!api.setMessageReaction) return null;
    const emoji = normalizeReactionEmoji(rawEmoji);
    try {
      await api.setMessageReaction(chatId, messageId, [{ type: "emoji", emoji }]);
      return emoji;
    } catch {
      // Fallback to universally allowed thumbs-up if group restricts custom reaction subset
      if (emoji !== "👍") {
        try {
          await api.setMessageReaction(chatId, messageId, [{ type: "emoji", emoji: "👍" }]);
          return "👍";
        } catch {
          return null;
        }
      }
      return null;
    }
  }

  /**
   * Zero-AI-cost organic reaction selector for passive group messages.
   * Enforces per-group cooldown so Cục Súc never spams reactions.
   */
  public pickOrganicReaction(
    chatId: number,
    text: string,
    now: number = Date.now(),
  ): TelegramReactionEmoji | null {
    const trimmed = text.trim();
    if (!trimmed || trimmed.startsWith("/") || trimmed.length < 3) {
      return null;
    }

    const lastAt = this.lastOrganicReactionAt.get(chatId);
    if (lastAt !== undefined && now - lastAt < this.reactionCooldownMs) {
      return null;
    }

    for (const rule of ORGANIC_REACTION_RULES) {
      if (rule.pattern.test(trimmed)) {
        const chosen = rule.emojis[Math.floor(Math.random() * rule.emojis.length)] ?? rule.emojis[0]!;
        this.lastOrganicReactionAt.set(chatId, now);
        return chosen;
      }
    }

    return null;
  }

  /**
   * Sends a Telegram interactive animated dice/expression emoji (🎲 🎯 🏀 ⚽ 🎳 🎰).
   */
  public async sendDice(
    api: TelegramPublishApi,
    chatId: number,
    emoji: TelegramDiceEmoji = "🎲",
    replyToMessageId?: number,
  ): Promise<TelegramDiceEmoji> {
    if (!api.sendDice) {
      throw new Error("Telegram API client does not support sendDice.");
    }
    const other = replyToMessageId
      ? { reply_parameters: { message_id: replyToMessageId, allow_sending_without_reply: true } }
      : undefined;
    await api.sendDice(chatId, emoji, other);
    return emoji;
  }

  private async getStickerSetCached(
    api: TelegramPublishApi,
    packName: string,
  ): Promise<Array<{ fileId: string; emoji?: string | undefined }>> {
    if (!api.getStickerSet) return [];
    const cached = this.stickerSetCache.get(packName);
    if (cached && Date.now() - cached.fetchedAt < STICKER_SET_CACHE_TTL_MS) {
      return cached.stickers;
    }

    try {
      const set = await api.getStickerSet(packName);
      const stickers = (set.stickers ?? []).map((s) => ({
        fileId: s.file_id,
        emoji: s.emoji,
      }));
      this.stickerSetCache.set(packName, { fetchedAt: Date.now(), stickers });
      return stickers;
    } catch {
      this.stickerSetCache.set(packName, { fetchedAt: Date.now(), stickers: [] });
      return [];
    }
  }

  /**
   * Sends an expressive sticker matching a mood/emoji/tag.
   * Priority:
   * 1) Group's learned/saved sticker library
   * 2) Group's /addpack & built-in official Telegram animated sticker packs (via getStickerSet)
   */
  public async sendSticker(
    api: TelegramPublishApi,
    chatId: number,
    query?: string,
    replyToMessageId?: number,
  ): Promise<{ source: string; fileId: string } | null> {
    if (!api.sendSticker) return null;
    const other = replyToMessageId
      ? { reply_parameters: { message_id: replyToMessageId, allow_sending_without_reply: true } }
      : undefined;

    // 1. Exact/fuzzy match in group's learned library
    const saved = await this.mediaLibrary.findMedia(chatId, "sticker", query, {
      allowRandomFallback: !query?.trim(),
    });
    if (saved) {
      await api.sendSticker(chatId, saved.telegramFileId, other);
      return { source: "group_library", fileId: saved.telegramFileId };
    }

    // 2. Match against Telegram sticker packs (group custom packs + official packs)
    const targetEmojis = query ? moodToTargetEmojis(query) : [];
    const packs = await this.mediaLibrary.getStickerPacks(chatId);
    const allStickers: Array<{ pack: string; fileId: string; emoji?: string | undefined }> = [];

    for (const pack of packs.slice(0, 8)) {
      const list = await this.getStickerSetCached(api, pack);
      for (const s of list) {
        allStickers.push({ pack, fileId: s.fileId, emoji: s.emoji });
      }
      if (targetEmojis.length > 0) {
        const directMatches = list.filter(
          (s) =>
            s.emoji &&
            (targetEmojis.includes(s.emoji) ||
              targetEmojis.includes(s.emoji.replace(/\uFE0F/g, "")) ||
              (query && query.includes(s.emoji))),
        );
        if (directMatches.length > 0) {
          const picked = directMatches[Math.floor(Math.random() * directMatches.length)]!;
          await api.sendSticker(chatId, picked.fileId, other);
          return { source: `pack:${pack}`, fileId: picked.fileId };
        }
      }
    }

    // Fallback: random sticker from group library, or from loaded official pack
    const randomSaved = await this.mediaLibrary.findMedia(chatId, "sticker", undefined, {
      allowRandomFallback: true,
    });
    if (randomSaved) {
      await api.sendSticker(chatId, randomSaved.telegramFileId, other);
      return { source: "group_library_random", fileId: randomSaved.telegramFileId };
    }

    if (allStickers.length > 0) {
      const picked = allStickers[Math.floor(Math.random() * allStickers.length)]!;
      await api.sendSticker(chatId, picked.fileId, other);
      return { source: `pack:${picked.pack}`, fileId: picked.fileId };
    }

    return null;
  }

  private async searchOnlineGif(query: string): Promise<string | null> {
    if (this.giphyApiKey) {
      try {
        const url = new URL("https://api.giphy.com/v1/gifs/search");
        url.searchParams.set("api_key", this.giphyApiKey);
        url.searchParams.set("q", query);
        url.searchParams.set("limit", "8");
        url.searchParams.set("rating", "pg-13");
        const res = await fetch(url.toString(), { signal: AbortSignal.timeout(10_000) });
        if (res.ok) {
          const payload = (await res.json()) as {
            data?: Array<{ images?: { downsized_medium?: { url?: string }; original?: { url?: string } } }>;
          };
          const items = payload.data ?? [];
          if (items.length > 0) {
            const pick = items[Math.floor(Math.random() * items.length)];
            const gifUrl = pick?.images?.downsized_medium?.url ?? pick?.images?.original?.url;
            if (gifUrl) return gifUrl;
          }
        }
      } catch {
        // Fall through cleanly
      }
    }

    if (this.tenorApiKey) {
      try {
        const url = new URL("https://tenor.googleapis.com/v2/search");
        url.searchParams.set("key", this.tenorApiKey);
        url.searchParams.set("q", query);
        url.searchParams.set("limit", "8");
        url.searchParams.set("contentfilter", "medium");
        url.searchParams.set("media_filter", "gif,mp4");
        const res = await fetch(url.toString(), { signal: AbortSignal.timeout(10_000) });
        if (res.ok) {
          const payload = (await res.json()) as {
            results?: Array<{ media_formats?: { mp4?: { url?: string }; gif?: { url?: string } } }>;
          };
          const items = payload.results ?? [];
          if (items.length > 0) {
            const pick = items[Math.floor(Math.random() * items.length)];
            const gifUrl = pick?.media_formats?.mp4?.url ?? pick?.media_formats?.gif?.url;
            if (gifUrl) return gifUrl;
          }
        }
      } catch {
        // Fall through cleanly
      }
    }

    return null;
  }

  private async findLocalSandboxGif(query?: string): Promise<string | null> {
    const folders = ["gifs", "memes"];
    const q = query ? stripAccents(query).toLowerCase() : "";
    const candidates: string[] = [];

    for (const dir of folders) {
      if (!(await this.sandbox.exists(dir))) continue;
      try {
        const entries = await this.sandbox.listDir(dir);
        for (const entry of entries) {
          if (entry.type !== "file") continue;
          if (!/\.(gif|mp4|webm)$/i.test(entry.name)) continue;
          candidates.push(entry.relativePath);
        }
      } catch {
        // ignore unreadable dir
      }
    }

    if (candidates.length === 0) return null;
    if (q) {
      const matched = candidates.filter((rel) => stripAccents(rel).toLowerCase().includes(q));
      if (matched.length > 0) {
        return matched[Math.floor(Math.random() * matched.length)] ?? null;
      }
    }
    return candidates[Math.floor(Math.random() * candidates.length)] ?? null;
  }

  /**
   * Sends a GIF/animation matching the query.
   * Priority:
   * 1) Group's learned/saved GIF library (instant)
   * 2) Local sandbox `gifs/` or `memes/` folder
   * 3) Optional Giphy/Tenor API (if configured in .env)
   * 4) Graceful fallback to an animated Telegram sticker matching the mood
   */
  public async sendGif(
    api: TelegramPublishApi,
    chatId: number,
    query?: string,
    caption?: string,
    replyToMessageId?: number,
  ): Promise<{ source: string; detail: string } | null> {
    const cleanCaption = caption?.trim().slice(0, 1024);
    const other: Record<string, unknown> = {
      ...(cleanCaption ? { caption: cleanCaption } : {}),
      ...(replyToMessageId
        ? { reply_parameters: { message_id: replyToMessageId, allow_sending_without_reply: true } }
        : {}),
    };

    // 1. Group's learned/saved GIF library
    if (api.sendAnimation) {
      const savedGif = await this.mediaLibrary.findMedia(chatId, "gif", query, {
        allowRandomFallback: !query?.trim(),
      });
      if (savedGif) {
        await api.sendAnimation(chatId, savedGif.telegramFileId, other);
        return { source: "group_library", detail: savedGif.id };
      }

      // 2. Local sandbox gifs/ or memes/
      const localRel = await this.findLocalSandboxGif(query);
      if (localRel) {
        const fileInfo = await this.sandbox.resolveReadableFile(localRel);
        await api.sendAnimation(chatId, new InputFile(fileInfo.absolutePath), other);
        return { source: "sandbox", detail: localRel };
      }

      // 3. Optional online GIF search (Giphy / Tenor)
      if (query?.trim()) {
        const onlineUrl = await this.searchOnlineGif(query.trim());
        if (onlineUrl) {
          try {
            const downloaded = await this.downloadRemoteMedia(onlineUrl);
            if (downloaded) {
              await api.sendAnimation(
                chatId,
                new InputFile(downloaded.buffer, downloaded.filename),
                other,
              );
              return { source: "online_gif", detail: onlineUrl };
            }
          } catch {
            // Fall through cleanly to local/sticker fallback
          }
        }
      }

      // 4. Random saved GIF from group library before falling back to animated sticker
      const anySavedGif = await this.mediaLibrary.findMedia(chatId, "gif", undefined, {
        allowRandomFallback: true,
      });
      if (anySavedGif) {
        await api.sendAnimation(chatId, anySavedGif.telegramFileId, other);
        return { source: "group_library_random", detail: anySavedGif.id };
      }
    }

    // 5. Animated Telegram sticker fallback (zero API key required!)
    const stickerFallback = await this.sendSticker(api, chatId, query, replyToMessageId);
    if (stickerFallback) {
      return { source: `animated_sticker:${stickerFallback.source}`, detail: stickerFallback.fileId };
    }

    return null;
  }

  private async downloadRemoteMedia(
    url: string,
  ): Promise<{ buffer: Buffer; filename: string; isGif: boolean } | null> {
    try {
      const fetched = await safeExternalFetch(url, {
        timeoutMs: 12_000,
        maxBytes: 10 * 1024 * 1024,
        maxRedirects: 3,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) CucSucBot/1.0",
          Accept: "image/*,video/mp4,*/*;q=0.8",
        },
      });
      const contentType = fetched.contentType.toLowerCase();
      if (
        contentType &&
        !contentType.startsWith("image/") &&
        !contentType.startsWith("video/") &&
        !contentType.includes("octet-stream")
      ) {
        return null;
      }

      const bytes = fetched.buffer;
      if (bytes.byteLength < 512) {
        return null;
      }

      const lowerUrl = fetched.finalUrl.toLowerCase();
      const isGif =
        contentType.includes("gif") ||
        contentType.includes("mp4") ||
        /\.(gif|mp4|webm)(?:\?|$)/i.test(lowerUrl);

      let ext = "jpg";
      if (contentType.includes("mp4") || /\.mp4(?:\?|$)/i.test(lowerUrl)) ext = "mp4";
      else if (isGif) ext = "gif";
      else if (contentType.includes("png") || /\.png(?:\?|$)/i.test(lowerUrl)) ext = "png";
      else if (contentType.includes("webp") || /\.webp(?:\?|$)/i.test(lowerUrl)) ext = "webp";

      return { buffer: bytes, filename: `meme.${ext}`, isGif };
    } catch {
      return null;
    }
  }

  private async fetchPublicRandomMeme(): Promise<{ url: string; title: string } | null> {
    try {
      const res = await fetch("https://meme-api.com/gimme", {
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        url?: string;
        title?: string;
        nsfw?: boolean;
        spoiler?: boolean;
      };
      if (data.nsfw || data.spoiler || !data.url || !/^https?:\/\//i.test(data.url)) {
        return null;
      }
      return { url: data.url, title: data.title?.trim() || "Meme nóng hổi" };
    } catch {
      return null;
    }
  }

  /**
   * Sends a meme:
   * - If `topic` matches a saved group meme (photo/gif/sticker), sends it instantly.
   * - If `topic` is a custom meme idea (or `forceGenerate` is true) and `imageGenerator` is available,
   *   generates a crisp custom meme using Antigravity's built-in image-generator!
   * - If no topic is given and group library has memes, picks a random saved meme; otherwise fetches
   *   a clean random meme or generates one.
   */
  public async sendMeme(
    api: TelegramPublishApi,
    chatId: number,
    options: {
      topic?: string | undefined;
      caption?: string | undefined;
      forceGenerate?: boolean | undefined;
      replyToMessageId?: number | undefined;
    } = {},
  ): Promise<{ source: string; detail: string } | null> {
    const topic = options.topic?.trim() ?? "";
    const cleanCaption = options.caption?.trim().slice(0, 1024);
    const baseOther: Record<string, unknown> = {
      ...(cleanCaption ? { caption: cleanCaption } : {}),
      ...(options.replyToMessageId
        ? { reply_parameters: { message_id: options.replyToMessageId, allow_sending_without_reply: true } }
        : {}),
    };

    // 1. Check group saved memes first (unless forceGenerate)
    if (!options.forceGenerate) {
      const savedMeme = await this.mediaLibrary.findMedia(
        chatId,
        topic ? ["meme", "gif"] : ["meme"],
        topic || undefined,
        { allowRandomFallback: !topic },
      );
      if (savedMeme) {
        if ((savedMeme.mediaType === "animation" || savedMeme.kind === "gif") && api.sendAnimation) {
          await api.sendAnimation(chatId, savedMeme.telegramFileId, baseOther);
        } else if ((savedMeme.mediaType === "sticker" || savedMeme.kind === "sticker") && api.sendSticker) {
          await api.sendSticker(chatId, savedMeme.telegramFileId, baseOther);
        } else {
          await api.sendPhoto(chatId, savedMeme.telegramFileId, baseOther);
        }
        return { source: "group_library", detail: savedMeme.id };
      }
    }

    // 2. If custom topic is requested, generate a hilarious custom meme with Antigravity image-generator
    if (topic && this.imageGenerator) {
      const memePrompt = [
        `Funny internet reaction meme image about: ${topic}.`,
        "Expressive hilarious facial expression or relatable comedic scene, punchy lighting, crisp high-resolution meme format, zero watermarks.",
        "If including short text, keep it minimal, bold, centered white Impact-style meme caption with black outline.",
      ].join(" ");
      const generated = await this.imageGenerator.generateAndSave({ prompt: memePrompt });
      const img = await this.sandbox.resolveReadableImage(generated.relativePath);
      await api.sendPhoto(
        chatId,
        new InputFile(img.absolutePath),
        cleanCaption ? { caption: cleanCaption } : undefined,
      );
      return { source: "generated_meme", detail: generated.relativePath };
    }

    // 3. Random public meme fallback (zero key) — download locally & upload as InputFile
    // so Telegram never fails with "400: failed to get HTTP URL content" on Reddit/CDN URLs.
    const publicMeme = await this.fetchPublicRandomMeme();
    if (publicMeme) {
      try {
        const downloaded = await this.downloadRemoteMedia(publicMeme.url);
        if (downloaded) {
          const cap = (cleanCaption || `😂 ${publicMeme.title}`).slice(0, 1024);
          const input = new InputFile(downloaded.buffer, downloaded.filename);
          if (downloaded.isGif && api.sendAnimation) {
            await api.sendAnimation(chatId, input, { caption: cap });
          } else {
            await api.sendPhoto(chatId, input, { caption: cap });
          }
          return { source: "public_meme_api", detail: publicMeme.url };
        }
      } catch {
        // Fall through cleanly to generated meme or animated sticker
      }
    }

    // 4. Fallback: generate an original witty meme if imageGenerator is available
    if (this.imageGenerator) {
      try {
        const fallbackTopic = topic || "funny relatable office chat reaction meme";
        const generated = await this.imageGenerator.generateAndSave({
          prompt: `Funny expressive internet reaction meme image about ${fallbackTopic}, crisp high quality, humorous expression, zero watermarks.`,
        });
        const img = await this.sandbox.resolveReadableImage(generated.relativePath);
        await api.sendPhoto(
          chatId,
          new InputFile(img.absolutePath),
          cleanCaption ? { caption: cleanCaption } : undefined,
        );
        return { source: "generated_meme_fallback", detail: generated.relativePath };
      } catch {
        // Fall through cleanly to sticker fallback
      }
    }

    // 5. Final fallback: animated sticker
    const sticker = await this.sendSticker(api, chatId, topic || "funny", options.replyToMessageId);
    if (sticker) {
      return { source: `sticker_fallback:${sticker.source}`, detail: sticker.fileId };
    }

    return null;
  }
}
