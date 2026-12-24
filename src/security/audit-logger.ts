import type { SandboxFs } from "./sandbox-fs.js";

export type AuditStatus = "allowed" | "denied" | "error";

export interface AuditRecord {
  timestamp: string;
  chatId: number;
  userId: number;
  username?: string;
  role: string;
  action: string;
  target?: string;
  status: AuditStatus;
  detail?: string;
}

const AUDIT_REL_PATH = ".bot/audit.jsonl";

export class AuditLogger {
  private readonly sandbox: SandboxFs;

  constructor(sandbox: SandboxFs) {
    this.sandbox = sandbox;
  }

  public async log(entry: Omit<AuditRecord, "timestamp">): Promise<void> {
    const record: AuditRecord = {
      timestamp: new Date().toISOString(),
      ...entry,
    };
    try {
      await this.sandbox.appendTextFile(AUDIT_REL_PATH, `${JSON.stringify(record)}\n`);
    } catch (err) {
      console.error("[AuditLogger] Failed to write audit entry:", err);
    }
  }
}
