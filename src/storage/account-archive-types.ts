export interface ArchiveGroup { chatId: number; title: string; protected: boolean }
export interface ArchiveMedia {
  key: string;
  kind: string;
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
  downloadable: boolean;
  protected: boolean;
}
export interface ArchiveMessage {
  chatId: number;
  messageId: number;
  text: string;
  date: string;
  editedAt?: string;
  outgoing: boolean;
  senderId?: string;
  topicId?: number;
  replyToMessageId?: number;
  media?: ArchiveMedia;
  raw: unknown;
}
export type ArchiveEvent = { kind: "message"; message: ArchiveMessage }
  | { kind: "delete"; chatId: number; messageIds: number[] }
  | { kind: "unscoped-delete" }
  | { kind: "source-error" };
export interface ArchiveSource {
  accountId(): Promise<string>;
  groups(): Promise<ArchiveGroup[]>;
  history(chatId: number, options: { offsetId: number; minId: number; limit: number }): Promise<ArchiveMessage[]>;
  media(chatId: number, messageId: number, key: string, signal: AbortSignal): AsyncIterable<Buffer>;
  subscribe(handler: (event: ArchiveEvent) => void): () => void;
}
export interface ArchiveCheckpoint {
  historyOffset: number;
  historyComplete: boolean;
  caughtUpThrough: number;
  catchupOffset: number;
  catchupHead: number;
  mediaScanAfter: string;
  nextPage: "history" | "catchup";
}
export const newArchiveCheckpoint = (): ArchiveCheckpoint => ({
  historyOffset: 0, historyComplete: false, caughtUpThrough: 0,
  catchupOffset: 0, catchupHead: 0, mediaScanAfter: "", nextPage: "history",
});
export interface ArchiveMediaJob {
  id: string;
  chatId: number;
  messageId: number;
  media: ArchiveMedia;
  status: "pending" | "saved" | "deferred" | "unavailable";
  attempts: number;
  retryAt: number;
  reason?: string;
  path?: string;
  bytes?: number;
  sha256?: string;
}
