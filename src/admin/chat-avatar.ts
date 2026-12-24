import type { PhotoRequest } from "../shared/member-photo.js";
import { photoMatches } from "../shared/member-photo.js";
import { MemberRosterStore } from "../storage/member-roster.js";
import { ArchiveMemberReader } from "./archive-members.js";
import type { ConsoleData } from "./console-data.js";
import type { ChatEvidenceResult } from "./chat-evidence.js";

export interface ChatAvatar { group: string; userId: number; messageId?: number }
type Candidate = { avatar: ChatAvatar; label: string; username: string | null };

/** Only return a scoped reference. Image bytes remain behind the authorized avatar endpoint. */
export async function chatAvatar(data: ConsoleData, scope: string, request: PhotoRequest, signal: AbortSignal): Promise<ChatEvidenceResult> {
  const empty = (answer: string): ChatEvidenceResult => ({ profile: { answer }, citations: [], coverage: [],
    omittedGroups: 0, validate: async () => true });
  if (scope === "all") return empty("Chọn một nhóm cụ thể để tìm ảnh thành viên trong nhóm đó.");
  const ref = await data.chatScope(scope);
  if (!request.target) return empty("Anh muốn xem avatar của ai? Nhập tên hoặc @username của thành viên.");
  const reader = new ArchiveMemberReader(data.sandbox);
  const archive = await reader.scan(ref, { remaining: 384 }, signal);
  signal.throwIfAborted();
  const roster = await new MemberRosterStore(data.sandbox).getMembers(ref.chatId);
  const known = new Map(roster.map(m => [m.userId, m]));
  const ids = new Set(roster.filter(m=>photoMatches(request.target,m)).map(m=>m.userId));
  for (const id of archive.members.keys()) ids.add(id);
  if (ref.account === "bot") {
    for (const m of (await data.members(scope, 0, { signal })).items) ids.add(Number(m.userId));
  }
  const resolve = async (userId: number): Promise<Candidate | null> => {
    const messageId = archive.members.get(userId)?.messageId;
    const identity = await data.memberName(scope, userId, messageId, signal);
    if (identity.userId !== userId || ("deleted" in identity && identity.deleted)) return null;
    const username = identity.username?.trim().replace(/^@+/, "") || null;
    const displayName = identity.displayName?.trim() || (username ? "@"+username : "");
    if (!displayName) return null;
    const member = { userId, username, displayName };
    const saved = known.get(userId);
    // An account may display a contact name instead of the public group name.
    const sameHandle = saved?.username && member.username && saved.username.toLowerCase() === member.username.toLowerCase();
    if (!photoMatches(request.target,member) && !(sameHandle && photoMatches(request.target,saved))) return null;
    const label = member.username && member.displayName.toLowerCase() !== "@"+member.username.toLowerCase()
      ? member.displayName+" (@"+member.username+")" : member.displayName;
    return { avatar:{group:scope,userId,...(messageId ? {messageId} : {})}, label, username:member.username };
  };
  const matches: Candidate[] = [];
  const selected = [...ids].slice(0, 24);
  let missed = 0;
  for (let offset=0; offset<selected.length; offset+=4) {
    signal.throwIfAborted();
    const batch = await Promise.all(selected.slice(offset,offset+4).map(id=>resolve(id).catch(()=>{ missed++; return null; })));
    for (const item of batch) if (item) matches.push(item);
  }
  signal.throwIfAborted();
  const partial = archive.limited || ids.size > selected.length || archive.unreadable > 0 || missed > 0;
  const coverage = [{ group:scope, title:ref.title, hits:matches.length, scanned:archive.scanned,
    note:"Tra hồ sơ theo tên và @username trong nhóm đã chọn. Đã xét "+selected.length+" tài khoản và "+archive.scanned+" tin gần nhất."
      + (partial ? " Phạm vi có giới hạn." : "") }];
  const validate = async () => {
    try {
      const current = await data.chatScope(scope);
      if (current.base !== ref.base || current.title !== ref.title) return false;
      for (const candidate of matches) {
        const fresh = await resolve(candidate.avatar.userId);
        if (!fresh || fresh.label !== candidate.label || fresh.username !== candidate.username) return false;
      }
      return true;
    } catch { return false; }
  };
  const one = matches.length === 1 ? matches[0] : undefined;
  const answer = one ? "Ảnh đại diện của "+one.label+" trong "+ref.title+"."+
      (request.face ? " Đây là avatar hồ sơ, chưa xác nhận người trong ảnh." : "")
    : matches.length ? "Có nhiều người trùng tên. Hãy hỏi lại bằng @username cụ thể.\n"+matches.slice(0,6).map(m=>"• "+m.label).join("\n")
    : "Chưa khớp được thành viên trong các hồ sơ đã xét. Thử nhập @username hoặc xem Hồ sơ thành viên.";
  return { profile: { answer, ...(one ? { avatar:one.avatar } : {}) }, coverage, omittedGroups:0, citations:[], validate };
}
