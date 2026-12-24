import fs from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import type { SandboxFs } from "../security/sandbox-fs.js";
import { redactSensitiveText } from "../security/pii-redactor.js";
import { archiveDigest, type ArchivedVersion } from "../storage/account-archive-store.js";
import type { RagSearchStep } from "../storage/hybrid-rag-index.js";
import type { ActionOutcome, ActionRequestRecord } from "./action-worker.js";
import { ArchiveExtraction } from "./archive-extraction.js";

const SHARDS = 64, BATCH = 150, MAX_TEXT = 32768, SEARCH_LIMIT = 20000, CANDIDATE_LIMIT = 100;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const normalized = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase();
interface Source { id: number; revision: string; date: string }
interface Document extends Source { text: string; run: string }
interface Summary {
  version: 1; account: string; chatId: number; sources: number; counts: number[];
  complete: boolean; at: string; scanned: number; excluded: number;
}
interface Run {
  before: number; scanned: number; indexed: number; unchanged: number; excluded: number;
  complete: boolean; outcome?: ActionOutcome;
}
export interface ArchiveRagHit {
  id: string; type: "archive_message" | "archive_extraction"; label: string; text: string;
  score: number; sourceRef: string; sources: Source[];
}

/** Derived owner index only. No bot-memory writes, network calls or media inference. */
export class ArchiveRagIndex {
  private readonly evidence: ArchiveExtraction;
  constructor(private readonly sandbox: SandboxFs, allowed: (chatId: number) => boolean) {
    this.evidence = new ArchiveExtraction(sandbox, allowed);
  }
  private target(account: string, chatId: number) { return `.bot/maintenance/archive-rag/${account}/m${-chatId}`; }
  private async read<T>(file: string, fallback: T): Promise<T> {
    try {
      const safe = await this.sandbox.resolveSafePath(file);
      if ((await fs.stat(safe)).size > 8 * 1048576) throw new Error("Kho chỉ mục vượt giới hạn đọc.");
      return JSON.parse(await fs.readFile(safe, "utf8")) as T;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback; throw error; }
  }
  private async write(file: string, value: unknown) {
    const data = JSON.stringify(value);
    if (Buffer.byteLength(data) > 8 * 1048576) throw new Error("Kho chỉ mục vượt giới hạn ghi; chưa tiến checkpoint.");
    await this.sandbox.makeDir(file.slice(0, file.lastIndexOf("/")));
    const tmp = await this.sandbox.resolveSafePath(`${file}.${randomUUID()}.tmp`);
    await fs.writeFile(tmp, data, { flag: "wx", mode: 0o600 });
    await fs.rename(tmp, await this.sandbox.resolveSafePath(file));
  }
  private async summary(account: string, chatId: number) {
    const summary = await this.read<Summary | null>(`${this.target(account, chatId)}/summary.json`, null);
    if (summary && (summary.version !== 1 || summary.account !== account || summary.chatId !== chatId
      || !Array.isArray(summary.counts) || summary.counts.length !== SHARDS
      || summary.counts.some(n => !Number.isSafeInteger(n) || n < 0)
      || summary.sources !== summary.counts.reduce((a, b) => a + b, 0))) throw new Error("Kho chỉ mục có thống kê không hợp lệ.");
    return summary;
  }
  private async shard(account: string, chatId: number, part: number) {
    const row = await this.read(`${this.target(account, chatId)}/parts/${part}.json`,
      { version: 1, account, chatId, documents: {} as Record<string, Document> });
    if (row.version !== 1 || row.account !== account || row.chatId !== chatId || !row.documents || typeof row.documents !== "object") {
      throw new Error("Kho chỉ mục sai phạm vi.");
    }
    for (const [id, doc] of Object.entries(row.documents)) {
      if (!doc || String(doc.id) !== id || !Number.isSafeInteger(doc.id) || doc.id < 1 || doc.id % SHARDS !== part
        || !/^[a-f0-9]{64}$/.test(doc.revision) || typeof doc.text !== "string" || doc.text.length > MAX_TEXT
        || typeof doc.date !== "string") throw new Error("Kho chỉ mục có nguồn không hợp lệ.");
    }
    return row;
  }
  private text(row: ArchivedVersion | null): string {
    if (!row || row.revision !== archiveDigest(row.message) || typeof row.message.text !== "string"
      || row.message.text.length > MAX_TEXT) return "";
    return redactSensitiveText(row.message.text).text.trim();
  }
  public async stats(chatId: number, account: string) {
    const scope = await this.evidence.scope(chatId, account);
    const summary = await this.summary(scope.account, chatId);
    return { available: Boolean(summary), sources: summary?.sources ?? 0, complete: summary?.complete ?? false,
      at: summary?.at ?? null, scanned: summary?.scanned ?? 0, excluded: summary?.excluded ?? 0, mode: "lexical" as const };
  }
  public async execute(req: ActionRequestRecord): Promise<ActionOutcome> {
    const scope = await this.evidence.scope(req.chatId, req.account), account = scope.account;
    const target = this.target(account, req.chatId), runFile = `${target}/runs/${digest(req.id)}.json`;
    const run = await this.read<Run>(runFile, { before: Number.MAX_SAFE_INTEGER, scanned: 0, indexed: 0, unchanged: 0, excluded: 0, complete: false });
    if (![run.before, run.scanned, run.indexed, run.unchanged, run.excluded].every(n => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error("Tác vụ có checkpoint RAG không hợp lệ.");
    }
    if (run.complete && run.outcome) return run.outcome;
    let ids: number[];
    try {
      ids = (await fs.readdir(await this.sandbox.resolveSafePath(`${scope.source}/messages`), { withFileTypes: true }))
        .filter(e => e.isDirectory() && /^[1-9]\d*$/.test(e.name)).map(e => Number(e.name))
        .filter(id => Number.isSafeInteger(id) && id < run.before).sort((a, b) => b - a);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; ids = []; }
    const batch = ids.slice(0, BATCH), excluded = await this.evidence.optedOut(req.chatId);
    const candidates = [];
    for (const id of batch) candidates.push({ id, row: await this.evidence.eligible(scope.source, id, req.chatId, excluded) });
    await this.evidence.scope(req.chatId, account);
    const freshExcluded = await this.evidence.optedOut(req.chatId);
    const parts = new Map<number, Awaited<ReturnType<ArchiveRagIndex["shard"]>>>();
    const summary = await this.summary(account, req.chatId);
    const counts = summary?.counts.slice() ?? Array<number>(SHARDS).fill(0);
    for (const candidate of candidates) {
      const id = candidate.id, part = id % SHARDS;
      if (!parts.has(part)) parts.set(part, await this.shard(account, req.chatId, part));
      const shard = parts.get(part)!;
      const current = await this.evidence.eligible(scope.source, id, req.chatId, freshExcluded);
      const text = current?.revision === candidate.row?.revision ? this.text(current) : "";
      if (!current || !text) { delete shard.documents[id]; run.excluded++; }
      else if (shard.documents[id]?.revision === current.revision && shard.documents[id]?.text === text) {
        // A replay after shard commit but before checkpoint commit counts this write once.
        if (shard.documents[id]?.run === req.id) run.indexed++; else run.unchanged++;
      } else {
        shard.documents[id] = { id, revision: current.revision, date: current.message.date, text, run: req.id };
        run.indexed++;
      }
      run.scanned++; run.before = id;
    }
    for (const [part, shard] of parts) {
      await this.write(`${target}/parts/${part}.json`, shard);
      counts[part] = Object.keys(shard.documents).length;
    }
    run.complete = ids.length <= BATCH;
    const sources = counts.reduce((a, b) => a + b, 0);
    const detail = `${run.complete ? "Đã quét hết lượt nguồn hiện có" : "Đang nhập archive theo từng lượt"}: ${run.scanned} tin đã xét; `
      + `${run.indexed} nguồn mới/cập nhật; ${run.unchanged} không đổi; ${run.excluded} bị loại hoặc nguồn thay đổi. `
      + `${sources} nguồn văn bản trong chỉ mục riêng. `
      + (run.complete && !sources ? "Không có nguồn văn bản đủ điều kiện. " : "")
      + "Truy hồi từ khoá; chưa tạo embedding hoặc phân tích nội dung tệp media. Tin đến sau lượt quét được nhập khi chạy lại.";
    run.outcome = { status: run.complete ? "completed" : "running", detail,
      trace: [{ id: "archive", status: "done", count: run.scanned, detail: "Đọc nguồn theo từng lượt tối đa 150 tin; giữ checkpoint khi khởi động lại." },
        { id: "validate", status: "done", count: run.indexed + run.unchanged, detail: "Kiểm tra nhóm/tài khoản, sửa/xoá, bảo vệ, từ chối phân tích và che thông tin bí mật." },
        { id: "index", status: "done", count: sources, detail: "Chỉ mục văn bản riêng cho trang quản trị; không nhập vào bộ nhớ hội thoại bot." },
        { id: "vector", status: "skipped", count: 0, detail: "Lượt nhập này không chạy model embedding." }] };
    await this.write(`${target}/summary.json`, { version: 1, account, chatId: req.chatId, sources, counts,
      complete: run.complete, at: new Date().toISOString(), scanned: run.scanned, excluded: run.excluded } satisfies Summary);
    await this.write(runFile, run);
    return run.outcome;
  }
  public async search(chatId: number, account: string, query: string, options: { chat?: boolean; signal?: AbortSignal } = {}) {
    const scanLimit = options.chat ? 5000 : SEARCH_LIMIT, candidateLimit = options.chat ? 8 : CANDIDATE_LIMIT;
    const start = performance.now(), scope = await this.evidence.scope(chatId, account);
    const summary = await this.summary(scope.account, chatId);
    const normalizedQuery = normalized(query.trim()).slice(0, 500);
    const terms = [...new Set(normalizedQuery.match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0, 32);
    const rank = (text: string) => {
      const words = normalized(text).match(/[\p{L}\p{N}]+/gu) ?? [], tokens = new Set(words);
      const matched = terms.filter(t => tokens.has(t)).length;
      // Word boundaries prevent "dữ" from matching "được"/"dưới" after accent folding.
      const minimum = Math.min(terms.length, Math.max(1, Math.ceil(terms.length * .6)));
      return matched >= minimum ? matched / terms.length
        + (` ${words.join(" ")} `.includes(` ${terms.join(" ")} `) ? 1 : 0) : 0;
    };
    const candidates: Array<{ doc: Document; score: number }> = [];
    let scanned = 0, matches = 0, limited = false, shards = 0;
    if (terms.length && summary) for (let part = 0; part < SHARDS; part++) {
      if (!summary.counts[part]) continue;
      options.signal?.throwIfAborted();
      if (options.chat && shards++ >= 16) { limited = true; break; }
      const shard = await this.shard(scope.account, chatId, part);
      for (const doc of Object.values(shard.documents)) {
        if (scanned >= scanLimit) { limited = true; break; }
        scanned++;
        const score = rank(doc.text); if (!score) continue;
        matches++; candidates.push({ doc, score });
        candidates.sort((a, b) => b.score - a.score || b.doc.id - a.doc.id);
        if (candidates.length > candidateLimit) candidates.pop();
      }
      if (limited) break;
    }
    const excluded = await this.evidence.optedOut(chatId);
    const hits: ArchiveRagHit[] = [];
    let rejected = 0;
    const cite = (source: Source) => `Tài khoản ${scope.account} · nhóm ${chatId} · Tin #${source.id} · ${source.date} · revision ${source.revision}`;
    for (const { doc, score } of candidates) {
      options.signal?.throwIfAborted();
      const current = await this.evidence.eligible(scope.source, doc.id, chatId, excluded);
      if (current?.revision !== doc.revision || this.text(current) !== doc.text) { rejected++; continue; }
      const source = { id: doc.id, revision: doc.revision, date: doc.date };
      hits.push({ id: `archive:${scope.account}:${chatId}:${doc.id}:${doc.revision}`, type: "archive_message",
        label: `Tin #${doc.id}`, text: doc.text, score, sourceRef: cite(source), sources: [source] });
    }
    let extractionLimited = false;
    if (terms.length) {
      const extracted = await this.evidence.list(chatId, scope.account, "", options.chat ? { maxRuns: 4, maxItems: 8, ...(options.signal ? { signal: options.signal } : {}) } : {});
      extractionLimited = extracted.limited;
      for (const [i, item] of extracted.items.entries()) {
        const score = rank(`${item.topic} ${item.text}`); if (!score) continue;
        hits.push({ id: `extraction:${scope.account}:${chatId}:${item.runId}:${i}`, type: "archive_extraction",
          label: item.topic, text: redactSensitiveText(item.text).text, score,
          sourceRef: item.sources.map(cite).join("; "), sources: item.sources });
      }
    }
    await this.evidence.scope(chatId, scope.account);
    const freshExcluded = await this.evidence.optedOut(chatId);
    const valid: ArchiveRagHit[] = [];
    for (const hit of hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))) {
      let visible = true;
      for (const source of hit.sources) {
        if ((await this.evidence.eligible(scope.source, source.id, chatId, freshExcluded))?.revision !== source.revision) { visible = false; break; }
      }
      if (visible) valid.push(hit); else rejected++;
      if (valid.length === 10) break;
    }
    const trace: RagSearchStep[] = [{ id: "archive", status: terms.length && (summary || valid.length) ? "done" : "skipped", count: scanned,
      durationMs: Math.round(performance.now() - start), detail: `Truy hồi văn bản archive theo đúng tài khoản/nhóm; ${rejected} ứng viên bị loại sau kiểm tra nguồn. `
        + `${matches > CANDIDATE_LIMIT || limited || extractionLimited ? "Phạm vi có giới hạn: tối đa 20.000 nguồn, 100 ứng viên và 100 mục chắt lọc." : "Đã xét hết phạm vi chỉ mục hiện có."}` }];
    return { available: Boolean(summary) || valid.length > 0, hits: valid, trace,
      stats: { sources: summary?.sources ?? 0, complete: summary?.complete ?? false, at: summary?.at ?? null },
      limited: limited || matches > candidateLimit || extractionLimited };
  }
}
