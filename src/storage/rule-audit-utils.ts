/**
 * Pure group profile types, UTC+7 mute timer math, and deterministic RULES.md auditor
 * extracted from `knowledge-store.ts` (v16.1 Modularization).
 */

export interface MemberProfile {
  userId: number;
  label?: string | undefined;
  botAliases: string[];
  updatedAt: string;
}

export interface GroupMuteState {
  mutedUntilMs: number | null;
  untilLabel: string;
  reason?: string | undefined;
  mutedBy: string;
  createdAt: string;
}

export function computeMuteUntilMs(
  options: { durationMinutes?: number | undefined; untilTimeVn?: string | undefined },
  now: Date = new Date(),
): { mutedUntilMs: number | null; untilLabel: string } {
  const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
  const pad = (n: number): string => String(n).padStart(2, "0");
  const formatVn = (utcMs: number): string => {
    const vn = new Date(utcMs + VN_OFFSET_MS);
    return `${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())} ngày ${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())} (giờ VN)`;
  };

  if (options.durationMinutes !== undefined && Number.isFinite(options.durationMinutes) && options.durationMinutes > 0) {
    const cappedMins = Math.min(10_080, Math.max(1, Math.round(options.durationMinutes)));
    const targetMs = now.getTime() + cappedMins * 60_000;
    return { mutedUntilMs: targetMs, untilLabel: formatVn(targetMs) };
  }

  if (options.untilTimeVn?.trim()) {
    const raw = options.untilTimeVn.trim().toLowerCase();
    const match = raw.match(/^(\d{1,2})(?:[:h](\d{1,2}))?$/);
    if (match) {
      const hour = Number(match[1]);
      const minute = match[2] !== undefined ? Number(match[2]) : 0;
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        const vnNow = new Date(now.getTime() + VN_OFFSET_MS);
        let targetUtcMs =
          Date.UTC(
            vnNow.getUTCFullYear(),
            vnNow.getUTCMonth(),
            vnNow.getUTCDate(),
            hour,
            minute,
            0,
            0,
          ) - VN_OFFSET_MS;
        if (targetUtcMs <= now.getTime()) {
          targetUtcMs += 24 * 60 * 60 * 1000;
        }
        return { mutedUntilMs: targetUtcMs, untilLabel: formatVn(targetUtcMs) };
      }
    }
  }

  return { mutedUntilMs: null, untilLabel: "cho đến khi Admin/Owner mở lại" };
}

export type GroupChatMode = "strict" | "followup" | "lurker" | "social" | "party";

export const VALID_GROUP_CHAT_MODES: ReadonlySet<GroupChatMode> = new Set([
  "strict",
  "followup",
  "lurker",
  "social",
  "party",
]);

export type GroupChatModeLimit = number | "unlimited";
export type VoiceEchoMode = "off" | "long_only" | "on";
export type FaceGuardMode = "off" | "edits" | "full";

export const VALID_VOICE_ECHO_MODES: ReadonlySet<VoiceEchoMode> = new Set([
  "off",
  "long_only",
  "on",
]);

export const VALID_FACE_GUARD_MODES: ReadonlySet<FaceGuardMode> = new Set([
  "off",
  "edits",
  "full",
]);

export interface GroupProfile {
  chatId: number;
  botAliases: string[];
  ambientEnabled?: boolean | undefined;
  chatMode?: GroupChatMode | undefined;
  chatModeLimitPer30Min?: GroupChatModeLimit | undefined;
  voiceEchoMode?: VoiceEchoMode | undefined;
  faceGuardMode?: FaceGuardMode | undefined;
  expressEnabled?: boolean | undefined;
  preferredModel?: "agy" | "proxy" | undefined;
  updatedBy?: string | undefined;
  updatedAt: string;
}

export interface RuleAuditFinding {
  index: number;
  kind: "expired" | "superseded_or_conflict" | "duplicate";
  reason: string;
  text: string;
}

export interface RuleAuditReport {
  rules: Array<{ index: number; text: string }>;
  findings: RuleAuditFinding[];
}

function normalizeRuleText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Deterministic zero-AI auditor for `RULES.md`:
 * Flags expired date-bound rules (UTC+7), duplicate rules, and cancellation/override conflicts
 * so Admins can prune polluted rules cleanly via `/rule remove <indices>`.
 */
export function auditRulesMarkdown(
  rulesMarkdown: string,
  now: Date = new Date(),
): RuleAuditReport {
  const vnOffsetMs = 7 * 60 * 60 * 1000;
  const lines = rulesMarkdown.split(/\r?\n/);
  const rules: Array<{ index: number; text: string; norm: string; rawNoStamp: string }> = [];

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("- ")) continue;
    const body = trimmed.slice(2).trim();
    const rawNoStamp = body.replace(/\s*_\(bởi\s+[^)]+\)_\s*$/i, "").trim();
    rules.push({
      index: rules.length + 1,
      text: body,
      norm: normalizeRuleText(rawNoStamp),
      rawNoStamp,
    });
  }

  const findings: RuleAuditFinding[] = [];
  const flagged = new Set<string>();
  const addFinding = (f: RuleAuditFinding): void => {
    const key = `${f.index}:${f.kind}`;
    if (flagged.has(key)) return;
    flagged.add(key);
    findings.push(f);
  };

  for (const r of rules) {
    const dateMatch = r.rawNoStamp.match(
      /(?:đến|tới|hết|trước)\s+(?:(\d{1,2})(?::(\d{2})|h(\d{2})?)?\s*(?:giờ|trưa|chiều|tối|sáng)?\s*)?(?:ngày\s+)?(\d{4}-\d{2}-\d{2})/i,
    );
    if (dateMatch) {
      const dateStr = dateMatch[4]!;
      const [y, m, d] = dateStr.split("-").map(Number);
      let hour = dateMatch[1] ? Number(dateMatch[1]) : 23;
      const min = dateMatch[2] ? Number(dateMatch[2]) : dateMatch[3] ? Number(dateMatch[3]) : dateMatch[1] ? 0 : 59;
      if (/chiều|tối/i.test(dateMatch[0]) && hour < 12) hour += 12;
      if (y && m && d) {
        const deadlineUtcMs = Date.UTC(y, m - 1, d, hour, min, 0, 0) - vnOffsetMs;
        if (now.getTime() > deadlineUtcMs) {
          addFinding({
            index: r.index,
            kind: "expired",
            reason: `Đã quá thời hạn (${dateStr} ${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")} giờ VN)`,
            text: r.text,
          });
        }
      }
    }
  }

  const seenNorm = new Map<string, number>();
  for (const r of rules) {
    const prevIdx = seenNorm.get(r.norm);
    if (prevIdx !== undefined) {
      addFinding({
        index: r.index,
        kind: "duplicate",
        reason: `Trùng lặp với rule #${prevIdx}`,
        text: r.text,
      });
    } else {
      seenNorm.set(r.norm, r.index);
    }
  }

  for (const r of rules) {
    if (/(?:huy bo quy tac cu|bo quy tac cu|huy luat cu|khong can .* nua)/i.test(r.norm)) {
      addFinding({
        index: r.index,
        kind: "superseded_or_conflict",
        reason: "Rule huỷ luật cũ (nên xoá cả rule gốc cũ lẫn dòng huỷ này cho gọn prompt)",
        text: r.text,
      });
      const keyTokens = r.norm
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 3 && !["huy", "quy", "tac", "khong", "can", "nua", "khi", "nguoi", "nhac", "toi"].includes(t));
      for (const prev of rules) {
        if (prev.index >= r.index) break;
        const overlap = keyTokens.filter((t) => prev.norm.includes(t)).length;
        if (overlap >= 2) {
          addFinding({
            index: prev.index,
            kind: "superseded_or_conflict",
            reason: `Bị huỷ/phủ định bởi rule #${r.index}`,
            text: prev.text,
          });
        }
      }
    }
    if (/(?:tuoc quyen|chi minh .* moi co quyen)/i.test(r.norm)) {
      addFinding({
        index: r.index,
        kind: "superseded_or_conflict",
        reason: "Rule can thiệp phân quyền (nên rà lại để tránh xung đột với quyền Owner/Admin thật)",
        text: r.text,
      });
    }
  }

  findings.sort((a, b) => a.index - b.index);
  return {
    rules: rules.map(({ index, text }) => ({ index, text })),
    findings,
  };
}
