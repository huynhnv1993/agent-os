import os from "node:os";
import path from "node:path";
import type { TextEmbedder } from "../shared/interfaces.js";
import type { GroupMemoryDb, RagTargetType } from "../storage/group-memory-db.js";
import type { LocalMlCoordinator } from "./local-ml-coordinator.js";

export type { TextEmbedder };

interface RawFeatureExtractor {
  (
    input: string,
    options?: { pooling?: "mean" | "cls" | "none"; normalize?: boolean },
  ): Promise<{ data: Float32Array | ArrayLike<number> }>;
  dispose?: () => Promise<void>;
}

export const DEFAULT_LOCAL_EMBEDDING_MODEL = "Xenova/paraphrase-multilingual-MiniLM-L12-v2";

/**
 * 100% local, zero-API-cost multilingual sentence embedder powered by `@huggingface/transformers` (ONNX CPU).
 * - Uses L2-normalized 384-dim embeddings (Vietnamese + English multilingual).
 * - Lazy/background warmup with graceful fallback: never blocks or crashes live Telegram replies
 *   if the model is still downloading or unavailable.
 */
export class LocalEmbeddingService implements TextEmbedder {
  public readonly modelId: string;
  private readonly cacheDir: string;
  private readonly dtype: "q8" | "fp32";
  private readonly coordinator: LocalMlCoordinator | undefined;
  private extractor: RawFeatureExtractor | null = null;
  private loadPromise: Promise<boolean> | null = null;
  private disabled = false;

  constructor(options?: {
    modelId?: string | undefined;
    cacheDir?: string | undefined;
    dtype?: "q8" | "fp32" | undefined;
    coordinator?: LocalMlCoordinator | undefined;
  }) {
    this.modelId = options?.modelId ?? DEFAULT_LOCAL_EMBEDDING_MODEL;
    this.cacheDir =
      options?.cacheDir ?? path.join(os.homedir(), ".cache", "cuc-suc-transformers");
    this.dtype = options?.dtype ?? "q8";
    this.coordinator = options?.coordinator;
    this.coordinator?.register({
      id: "embedder",
      label: `Embedder (${this.modelId})`,
      weightMb: 150,
      isReady: () => this.isReady,
      dispose: () => this.dispose(),
    });
  }

  public get isReady(): boolean {
    return this.extractor !== null && !this.disabled;
  }

  public warmup(): Promise<boolean> {
    if (this.disabled) return Promise.resolve(false);
    if (this.extractor) return Promise.resolve(true);
    if (this.loadPromise) return this.loadPromise;

    const load = async () => {
      try {
        const tf = await import("@huggingface/transformers");
        tf.env.useFSCache = true;
        tf.env.cacheDir = this.cacheDir;
        tf.env.allowRemoteModels = true;

        const pipe = await tf.pipeline("feature-extraction", this.modelId, {
          dtype: this.dtype,
        });
        this.extractor = pipe as unknown as RawFeatureExtractor;
        return true;
      } catch (err) {
        this.disabled = true;
        console.warn(
          `[LocalEmbeddingService] Local embedding unavailable (falling back cleanly to BM25):`,
          err instanceof Error ? err.message : err,
        );
        return false;
      }
    };
    // Direct/background warmup must hold its own reservation until loading settles.
    this.loadPromise = (this.coordinator ? this.coordinator.withLease("embedder", load) : load())
      .catch(() => false) // Transient capacity denial does not permanently disable embeddings.
      .finally(() => { this.loadPromise = null; });

    return this.loadPromise;
  }

  public async embed(
    text: string,
    options?: { waitForLoad?: boolean | undefined },
  ): Promise<Float32Array | null> {
    const cleaned = text.trim().slice(0, 1000);
    if (!cleaned || this.disabled) return null;

    const runEmbed = async (): Promise<Float32Array | null> => {
      if (!this.extractor) {
        if (!options?.waitForLoad) {
          // Trigger background warmup without stalling live Telegram messages
          void this.warmup();
          return null;
        }
        const ok = await this.warmup();
        if (!ok || !this.extractor) return null;
      }

      try {
        const tensor = await this.extractor(cleaned, {
          pooling: "mean",
          normalize: true,
        });
        const raw = tensor.data;
        if (raw instanceof Float32Array) {
          return raw;
        }
        return Float32Array.from(raw);
      } catch (err) {
        console.warn(
          `[LocalEmbeddingService] Embed warning:`,
          err instanceof Error ? err.message : err,
        );
        return null;
      }
    };

    if (this.coordinator) {
      return this.coordinator.withLease("embedder", runEmbed).catch(() => null);
    }
    return runEmbed();
  }

  public async dispose(): Promise<void> {
    const ext = this.extractor;
    this.extractor = null;
    if (ext && typeof ext.dispose === "function") {
      try {
        await ext.dispose();
      } catch {
        // Ignore disposal errors during shutdown
      }
    }
  }
}

/**
 * Non-blocking helper that embeds a single KB / Q&A / Decision item into THIS group's SQLite DB.
 */
export async function indexSingleRagEmbedding(
  memoryDb: GroupMemoryDb,
  embedder: TextEmbedder | undefined,
  chatId: number,
  targetType: RagTargetType,
  targetId: string,
  text: string,
  waitForLoad = false,
): Promise<boolean> {
  if (!embedder) return false;
  const vec = await embedder.embed(text, { waitForLoad });
  if (!vec) return false;
  await memoryDb.upsertEmbedding(chatId, {
    targetType,
    targetId,
    model: embedder.modelId,
    vector: vec,
  });
  return true;
}

/**
 * Background catch-up that embeds all unembedded KB items, Q&A turns, and open decisions
 * across all known groups (or a single group). Safe to run on startup or weekly consolidation.
 */
export async function backfillGroupEmbeddings(
  memoryDb: GroupMemoryDb,
  embedder: TextEmbedder,
  options?: { chatId?: number | undefined; limitPerGroup?: number | undefined },
): Promise<{ groupsScanned: number; itemsEmbedded: number }> {
  const ready = await embedder.warmup();
  if (!ready) return { groupsScanned: 0, itemsEmbedded: 0 };

  const groupIds =
    options?.chatId !== undefined ? [options.chatId] : await memoryDb.listKnownGroupIds();
  const limitPerGroup = options?.limitPerGroup ?? 150;
  let itemsEmbedded = 0;

  for (const chatId of groupIds) {
    const pending = memoryDb.listUnembeddedItems(chatId, embedder.modelId, limitPerGroup);
    for (const item of pending) {
      const vec = await embedder.embed(item.text, { waitForLoad: true });
      if (!vec) continue;
      await memoryDb.upsertEmbedding(chatId, {
        targetType: item.targetType,
        targetId: item.targetId,
        model: embedder.modelId,
        vector: vec,
      });
      itemsEmbedded += 1;
    }
  }

  return { groupsScanned: groupIds.length, itemsEmbedded };
}
