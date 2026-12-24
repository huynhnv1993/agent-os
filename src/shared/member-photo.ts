export interface PhotoMember {
  userId: number;
  displayName: string;
  username?: string | null | undefined;
}
export interface PhotoRequest { target: string; face: boolean }

const fold = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/\s+/g, " ").trim();

function photoWords(text: string, aliases: string[]): string | null {
  if (text.length > 220 || /[\r\n]/.test(text)) return null;
  // Preserve the noun before accent folding, so “cho anh Tuấn” is not a photo request.
  const vietnamese = text.normalize("NFC").toLowerCase()
    .replace(/(^|\s)ảnh(?=\s|[.!?,]|$)/gu, "$1hình")
    .replace(/(^|\s)đó(?=\s|[.!?,]|$)/gu, "$1kia"); // “đó” is not the surname Đỗ.
  let input = fold(vietnamese).replace(/[.!?,\s]+$/, "");
  const names = aliases.map(fold).filter(Boolean).sort((a,b)=>b.length-a.length);
  for (const alias of names) {
    if (input.startsWith(alias) && /^[\s,:!]/.test(input.slice(alias.length))) {
      input = input.slice(alias.length).replace(/^[\s,:!]+/, ""); break;
    }
  }
  // Only detach a trailing name when marked as a vocative. An unmarked last
  // word can be part of the member's name, even if it matches a bot alias.
  const tail = input.replace(/ oi$/, "");
  for (const alias of names) {
    if (!tail.endsWith(alias)) continue;
    const prefix = tail.slice(0, -alias.length);
    if (!/[\s,:!]$/.test(prefix)) continue;
    if (tail !== input || /(?:[,!:]\s*| (?:di|nhe|nha|voi|khong|a) )$/.test(prefix)) {
      input = prefix.replace(/[\s,:!]+$/, "");
    }
    break;
  }
  return input.replace(/^(?:oi[\s,:!]+)?(?:em |ban )?(?:vui long |hay |co the )?/, "");
}

/** Accept direct profile requests only. Never interpret a quoted passage or an edit as permission to publish. */
export function memberPhotoRequest(text: string, aliases: string[] = []): PhotoRequest | null {
  const input = photoWords(text, aliases);
  return input ? parsePhotoSubject(input) : null;
}

/** Availability questions never grant permission to publish a photo. */
export function telegramPhotoRequest(text: string, aliases: string[]) {
  const input = photoWords(text, aliases);
  if (!input) return null;
  const question = /^co ((?:hinh|avatar|ava|anh dai dien|khuon mat|chan dung)\b.+?) (?:khong|ko|chua)(?: em| ban)?(?: a)?$/.exec(input);
  const subject = parsePhotoSubject(question ? "xem " + question[1] : input);
  return subject && { ...subject, availabilityOnly: Boolean(question) };
}

function parsePhotoSubject(input: string): PhotoRequest | null {
  input = input.replace(/(?: (?:nhe|nha|di|voi|giup toi|giup anh|duoc khong|khong))+(?: a)?$/, "")
    .replace(/ trong nhom nay$/, "");
  const action = /^(?:(?:cho|gui|lay|tim|hien|mo|show)(?: (?:giup|cho)){0,2}(?: (?:toi|minh|anh|em|xin))?(?: xem| xin)?|xem|xin)\s+/.exec(input);
  if (action) {
    input = input.slice(action[0].length);
    // Keep unaccented “cho anh cua ...” and “cho anh thanh vien ...” explicit.
    if (action[0].endsWith(" anh ") && /^(?:cua|thanh vien|anh|chi|ban|em)(?: |$)/.test(input)) input = "anh " + input;
  }
  const match = /^(?:(?:anh|hinh) )?(avatar|ava|dai dien|profile picture|khuon mat|mat|chan dung)(?: |$)/.exec(input);
  if (!match) {
    if (!action) return null;
    const explicit = /^(anh|hinh) (?:cua |thanh vien(?: |$)|anh |chi |ban |em |@)/.test(input);
    // “Tìm ảnh …” can be an archive search. Only direct requests accept a bare name.
    if (!explicit && (!/^(cho|gui|xem|xin|lay|show) /.test(action[0]) || !/^hinh(?: |$)/.test(input))) return null;
  }
  const subject = input.slice(match?.[0].length ?? input.split(" ",1)[0]!.length).trim().replace(/^cua /, "");
  // A reply alone is not a request for the sender's avatar. Keep “cho ảnh” in the media flow.
  if (!match && !subject) return null;
  if (/^(?:cho|den|cua|nay|kia)(?: |$)/.test(subject)) return null;
  const target = /^(?:thanh vien|(?:thanh vien|nguoi|ban|anh|chi) nay)$/.test(subject)
    ? "" : subject.replace(/^(?:thanh vien )?(?:anh |chi |ban |em |ong |co )?/, "").trim();
  if (target && !/^(?:@[a-z0-9_]{1,32}|[a-z0-9_]+(?: [a-z0-9_]+){0,5})$/.test(target)) return null;
  if (!target.startsWith("@")) {
    // Reject foreign/group subjects, archive time references and editing instructions before any lookup.
    if (/\b(?:nhom|lich su|tin nhan|trong anh|trong hinh|bao cao|tai lieu)\b/.test(target)) return null;
    if (/\b(?:(?:da|vua|toi) (?:gui|dang|chup|chia se)|hom qua|hom nay|hoi hom|moi nhat|cu cua)\b/.test(target)) return null;
    if (/\b(?:cat mat|chinh sua|tao moi|doi nen|ghep mat|de (?:sua|cat|chinh|ghep|tao))\b/.test(target)) return null;
    if (!match && /^(?:dep|cu|moi|nua|khac)$/.test(target)) return null;
  }
  return { target, face: /^(?:khuon mat|mat|chan dung)$/.test(match?.[1] ?? "") };
}

export function photoMatches(target: string, member: PhotoMember) {
  if (!target || !Number.isSafeInteger(member.userId) || member.userId <= 0) return false;
  const handle = member.username?.replace(/^@/, "").toLowerCase();
  if (target.startsWith("@")) return handle === target.slice(1);
  const words = fold(member.displayName).replace(/[^a-z0-9_]+/g, " ").trim();
  return handle === target || (" " + words + " ").includes(" " + target + " ");
}
