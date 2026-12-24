import crypto from "node:crypto";
import type { SandboxFs } from "../security/sandbox-fs.js";

export interface LedgerEntry {
  id: string;
  title: string;
  amount: number;
  payer: string;
  participants: string[];
  perPerson: number;
  createdAt: string;
}

interface GroupLedgerFile {
  chatId: number;
  entries: LedgerEntry[];
  updatedAt: string;
}

const MAX_ENTRIES = 200;

function ledgerPath(chatId: number): string {
  if (!Number.isSafeInteger(chatId)) {
    throw new Error(`Invalid Telegram chatId: ${chatId}`);
  }
  return `.bot/groups/${String(chatId).replace("-", "m")}/LEDGER.json`;
}

function normalizePerson(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

export function formatVnd(amount: number): string {
  return `${Math.round(amount).toLocaleString("vi-VN")}đ`;
}

export class GroupLedgerStore {
  private readonly sandbox: SandboxFs;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(sandbox: SandboxFs) {
    this.sandbox = sandbox;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(task, task);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async load(chatId: number): Promise<GroupLedgerFile> {
    const rel = ledgerPath(chatId);
    if (!(await this.sandbox.exists(rel))) {
      return { chatId, entries: [], updatedAt: new Date().toISOString() };
    }
    try {
      const raw = await this.sandbox.readTextFile(rel);
      const parsed = JSON.parse(raw) as Partial<GroupLedgerFile>;
      return {
        chatId,
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      };
    } catch {
      return { chatId, entries: [], updatedAt: new Date().toISOString() };
    }
  }

  private async save(data: GroupLedgerFile): Promise<void> {
    data.updatedAt = new Date().toISOString();
    await this.sandbox.writeTextFile(ledgerPath(data.chatId), `${JSON.stringify(data, null, 2)}\n`);
  }

  public async addBill(
    chatId: number,
    input: {
      title: string;
      amount: number;
      payer: string;
      participants: string[];
    },
  ): Promise<LedgerEntry> {
    const title = input.title.trim();
    if (!title) throw new Error("Thiếu mô tả khoản chi.");
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      throw new Error("Số tiền phải là số dương.");
    }
    const payer = normalizePerson(input.payer);
    const participants = Array.from(
      new Set(input.participants.map(normalizePerson).filter(Boolean)),
    );
    if (participants.length === 0) {
      throw new Error("Cần ít nhất 1 người tham gia chia tiền.");
    }

    const amount = Math.round(input.amount);
    const perPerson = Math.round(amount / participants.length);

    return this.enqueue(async () => {
      const data = await this.load(chatId);
      const entry: LedgerEntry = {
        id: crypto.randomBytes(3).toString("hex"),
        title: title.slice(0, 200),
        amount,
        payer,
        participants,
        perPerson,
        createdAt: new Date().toISOString(),
      };
      data.entries.push(entry);
      if (data.entries.length > MAX_ENTRIES) {
        data.entries = data.entries.slice(-MAX_ENTRIES);
      }
      await this.save(data);
      return entry;
    });
  }

  public async clearLedger(chatId: number): Promise<void> {
    await this.enqueue(async () => {
      await this.save({ chatId, entries: [], updatedAt: new Date().toISOString() });
    });
  }

  public async getSummary(chatId: number): Promise<{
    entries: LedgerEntry[];
    totalSpent: number;
    balances: Array<{ person: string; net: number }>;
  }> {
    const data = await this.load(chatId);
    const balancesMap = new Map<string, number>();
    let totalSpent = 0;

    for (const e of data.entries) {
      totalSpent += e.amount;
      balancesMap.set(e.payer, (balancesMap.get(e.payer) ?? 0) + e.amount);
      const share = e.amount / e.participants.length;
      for (const p of e.participants) {
        balancesMap.set(p, (balancesMap.get(p) ?? 0) - share);
      }
    }

    const balances = [...balancesMap.entries()]
      .map(([person, net]) => ({ person, net: Math.round(net) }))
      .sort((a, b) => b.net - a.net);

    return { entries: data.entries, totalSpent, balances };
  }

  public async formatSummary(chatId: number): Promise<string> {
    const s = await this.getSummary(chatId);
    if (s.entries.length === 0) {
      return "💰 Sổ chi tiêu nhóm hiện đang trống.\nDùng `/bill 450k Ăn trưa | @A @B @C` hoặc nhắn tự nhiên nhờ bot chia bill nhé!";
    }

    const recent = s.entries
      .slice(-8)
      .map(
        (e) =>
          `• [${e.id}] ${e.title}: ${formatVnd(e.amount)} (${e.payer} trả, chia ${e.participants.length} người = ${formatVnd(e.perPerson)}/người)`,
      );

    const balanceLines = s.balances.map((b) => {
      if (b.net > 0) return `  ➕ ${b.person}: được nhận ${formatVnd(b.net)}`;
      if (b.net < 0) return `  ➖ ${b.person}: cần trả ${formatVnd(Math.abs(b.net))}`;
      return `  ✅ ${b.person}: hòa`;
    });

    return [
      `💰 Sổ quỹ nhóm (${s.entries.length} khoản, tổng ${formatVnd(s.totalSpent)}):`,
      ...recent,
      "",
      "📊 Tổng kết công nợ:",
      ...balanceLines,
      "",
      "(Admin dùng `/bill clear confirm` để chốt sổ khi đã thanh toán xong)",
    ].join("\n");
  }
}
