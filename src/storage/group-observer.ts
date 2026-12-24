import type { SandboxFs } from "../security/sandbox-fs.js";
import type { KnowledgeStore } from "./knowledge-store.js";

export interface ObservedGroupMessage {
  timestamp: string;
  messageId?: number | undefined;
  topicId?: number | undefined;
  replyToMessageId?: number | undefined;
  artifactRefs?: string[] | undefined;
  origin?: "bot-api" | "mtproto-live" | "mtproto-sync" | undefined;
  chatId: number;
  userId: number;
  speaker: string;
  kind: "text" | "photo" | "video" | "document" | "other";
  content: string;
}

export interface TextGenerator {
  generate(prompt: string): Promise<{ text: string }>;
}

export interface GroupObserverOptions {
  isGroupAllowed?: (chatId: number) => boolean;
  enabled: boolean;
  minMessages: number;
  intervalMs: number;
  compactMaxChars: number;
}

export interface FlushSummaryResult {
  summarizedCount: number;
  compacted: boolean;
  summaryPreview?: string;
}

function groupFolderPrefix(chatId: number): string {
  return `.bot/groups/${String(chatId).replace("-", "m")}`;
}

export class GroupMemoryObserver {
  private readonly sandbox: SandboxFs;
  private readonly store: KnowledgeStore;
  private readonly ai: TextGenerator;
  private readonly options: GroupObserverOptions;
  private readonly buffers = new Map<number, ObservedGroupMessage[]>();
  private readonly summarizingChats = new Set<number>();
  private intervalTimer: NodeJS.Timeout | null = null;

  constructor(
    sandbox: SandboxFs,
    store: KnowledgeStore,
    ai: TextGenerator,
    options: GroupObserverOptions,
  ) {
    this.sandbox = sandbox;
    this.store = store;
    this.ai = ai;
    this.options = options;
  }

  public start(): void {
    if (!this.options.enabled || this.intervalTimer) {
      return;
    }
    this.intervalTimer = setInterval(() => {
      void this.flushEligibleGroups(3);
    }, this.options.intervalMs);
    this.intervalTimer.unref();
  }

  public stop(): void {
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
  }

  public getBufferedCount(chatId: number): number {
    return this.buffers.get(chatId)?.length ?? 0;
  }

  /**
   * Passively records every group message to the daily raw JSONL transcript
   * and triggers automatic summarization when buffer reaches threshold.
   */
  public async observe(msg: Omit<ObservedGroupMessage, "timestamp"> & { timestamp?: string | undefined }): Promise<void> {
    if (!this.options.enabled || this.options.isGroupAllowed?.(msg.chatId) === false) {
      return;
    }

    const cleanedContent = msg.content.trim();
    if (!cleanedContent) {
      return;
    }

    const entry: ObservedGroupMessage = {
      ...msg,
      timestamp: msg.timestamp ?? new Date().toISOString(),
      content: cleanedContent.slice(0, 2000),
    };

    const dateStr = entry.timestamp.slice(0, 10);
    const transcriptPath = `${groupFolderPrefix(entry.chatId)}/transcript-${dateStr}.jsonl`;
    try {
      await this.sandbox.appendTextFile(transcriptPath, `${JSON.stringify(entry)}\n`);
    } catch (err) {
      console.error("[GroupMemoryObserver] Failed to write transcript:", err);
    }

    const buf = this.buffers.get(entry.chatId) ?? [];
    buf.push(entry);
    this.buffers.set(entry.chatId, buf);

    if (buf.length >= this.options.minMessages && !this.summarizingChats.has(entry.chatId)) {
      void this.flushGroup(entry.chatId).catch((err) => {
        console.error(`[GroupMemoryObserver] Auto-summary error for chat ${entry.chatId}:`, err);
      });
    }
  }

  public async flushEligibleGroups(minCount: number): Promise<void> {
    for (const [chatId, buf] of this.buffers.entries()) {
      if (buf.length >= minCount && !this.summarizingChats.has(chatId)) {
        await this.flushGroup(chatId).catch((err) => {
          console.error(`[GroupMemoryObserver] Periodic summary error for chat ${chatId}:`, err);
        });
      }
    }
  }

  public async flushGroup(chatId: number): Promise<FlushSummaryResult> {
    if (this.options.isGroupAllowed?.(chatId) === false) {
      this.buffers.delete(chatId);
      return { summarizedCount: 0, compacted: false };
    }
    if (this.summarizingChats.has(chatId)) {
      return { summarizedCount: 0, compacted: false };
    }

    const pending = this.buffers.get(chatId);
    if (!pending || pending.length === 0) {
      return { summarizedCount: 0, compacted: false };
    }

    // Take snapshot & clear active buffer so new incoming messages aren't dropped
    const batch = pending.splice(0, pending.length);
    this.summarizingChats.add(chatId);

    try {
      const existingMemory = await this.store.getGroupLongTermMemory(chatId);
      const formattedBatch = this.store.filterHistoricalEvidence(chatId, batch
        .map((m) => `[${m.timestamp.slice(11, 16)}] ${m.speaker} (${m.kind}): ${m.content}`)
        .join("\n"));

      const prompt = [
        "Bạn là bộ tóm tắt bộ nhớ dài hạn cho nhóm Telegram.",
        "Hãy đọc đoạn hội thoại mới bên dưới và rút trích CHỈ các thông tin đáng nhớ lâu dài (quyết định, sự kiện, lịch hẹn, link/tài liệu quan trọng, vấn đề kỹ thuật, sở thích/thông tin thành viên, đầu việc).",
        "BỎ QUA hoàn toàn xã giao vô nghĩa (ok, haha, chào hỏi, spam).",
        "Nếu đoạn chat KHÔNG có gì đáng lưu lâu dài, hãy trả về đúng 1 từ: SKIP",
        "Nếu có, trả về 2-8 gạch đầu dòng ngắn gọn bằng tiếng Việt (không giải thích thừa).",
        "",
        "=== BỘ NHỚ HIỆN TẠI (tránh ghi trùng) ===",
        existingMemory.slice(-3000),
        "",
        "=== ĐOẠN HỘI THOẠI MỚI ===",
        formattedBatch,
      ].join("\n");

      const result = await this.ai.generate(prompt);
      const summary = result.text.trim();

      if (!summary || /^skip\b/i.test(summary)) {
        return { summarizedCount: batch.length, compacted: false };
      }

      const updatedMemory = await this.store.appendGroupLongTermSummary(chatId, summary);
      let compacted = false;

      if (updatedMemory.length > this.options.compactMaxChars) {
        const compactPrompt = [
          "Bộ nhớ dài hạn của nhóm Telegram đang khá dài. Hãy nén và tối ưu hóa lại toàn bộ nội dung dưới đây thành bộ nhớ súc tích, phân nhóm rõ ràng theo chủ đề (Thông tin chung, Thành viên, Quyết định & Công việc, Link & Tài liệu), loại bỏ thông tin trùng lặp hoặc lỗi thời nhưng GIỮ ĐỦ mọi sự kiện/số liệu quan trọng.",
          "Chỉ xuất ra nội dung Markdown đã tối ưu bằng tiếng Việt.",
          "",
          updatedMemory,
        ].join("\n");

        const compactResult = await this.ai.generate(compactPrompt);
        const compactedText = compactResult.text.trim();
        if (compactedText.length > 50) {
          await this.store.replaceGroupLongTermMemoryWithArchive(chatId, compactedText);
          compacted = true;
        }
      }

      return {
        summarizedCount: batch.length,
        compacted,
        summaryPreview: summary.slice(0, 600),
      };
    } catch (err) {
      // Put batch back at front if summarization failed so data isn't lost (cap at 200 to bound RAM)
      const currentBuf = this.buffers.get(chatId) ?? [];
      this.buffers.set(chatId, [...batch, ...currentBuf].slice(-200));
      throw err;
    } finally {
      this.summarizingChats.delete(chatId);
    }
  }
}
