import type { ResolvedMediaRequest } from "./media-request.js";

/** Application evidence, never a model-assigned identity or an authorization. */
export interface ImageArtifact {
  source?: string;
  telegramFileId?: string;
  artifactId?: string;
  outputKind?: "original" | "face";
  subjectUserIds?: readonly number[];
  senderUserId?: number;
}

export interface ImageFocusScope { chatId: number; userId: number; topicId?: number | undefined }
export interface ImageFocusTurn { revision: number; startedAt: number }

/** Scoped, bounded working memory. Old consent callbacks cannot replace newer selections. */
export class ImageFocusStore {
  private readonly entries = new Map<string, { turn: ImageFocusTurn; at: number; image?: ImageArtifact }>();
  private revision = 0;
  constructor(private readonly ttlMs = 30 * 60_000, private readonly capacity = 100) {}

  beginTurn(now = Date.now()): ImageFocusTurn { return { revision: ++this.revision, startedAt: now }; }

  private key(scope: ImageFocusScope): string { return `${scope.chatId}:${scope.topicId ?? 0}:${scope.userId}`; }

  get(scope: ImageFocusScope, now = Date.now()): ImageArtifact | undefined {
    for (const [key, entry] of this.entries) if (now - entry.at >= this.ttlMs) this.entries.delete(key);
    const image = this.entries.get(this.key(scope))?.image;
    return image ? { ...image, ...(image.subjectUserIds ? { subjectUserIds: [...image.subjectUserIds] } : {}) } : undefined;
  }

  set(scope: ImageFocusScope, turn: ImageFocusTurn, image?: ImageArtifact, now = Date.now()): void {
    this.get(scope, now);
    const key = this.key(scope);
    if (now - turn.startedAt >= this.ttlMs || (this.entries.get(key)?.turn.revision ?? 0) > turn.revision) return;
    this.entries.delete(key);
    this.entries.set(key, { turn, at: now, ...(image ? { image: { ...image, ...(image.subjectUserIds ? { subjectUserIds: [...image.subjectUserIds] } : {}) } } : {}) });
    while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
  }
}

/** A retrieval guard exemption applies only to the exact established output and matching evidence. */
export function isFocusedImageEdit(source: string, focus: ImageArtifact | undefined, request?: ResolvedMediaRequest): boolean {
  if (!focus?.source || source !== focus.source) return false;
  if (!request) return true;
  return request.unresolved.length === 0
    && (request.input.outputKind !== "face" || focus.outputKind === "face")
    && request.subjectUserIds.every(id => focus.subjectUserIds?.includes(id))
    && (request.senderUserId === undefined || request.senderUserId === focus.senderUserId)
    && (request.excludedSenderUserIds.length === 0 || (focus.senderUserId !== undefined && !request.excludedSenderUserIds.includes(focus.senderUserId)));
}
