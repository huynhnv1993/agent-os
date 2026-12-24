import { z } from "zod";
import type { EntityGraphStore } from "../storage/entity-graph.js";
import { normalizeVietnameseSearchText } from "../shared/text-vector.js";

const personRefSchema = z.union([
  z.object({ kind: z.literal("self") }),
  z.object({ kind: z.literal("person"), name: z.string().trim().min(1).max(120).describe("One exact known username, alias or full name. Prefer @username; do not concatenate display name and username.") }),
]);

export const mediaRequestSchema = z.object({
  subjects: z.array(personRefSchema).max(6).default([]).describe("People required to appear IN the image; never inferred from who uploaded it."),
  sender: z.object({
    include: personRefSchema.nullish().describe("null unless the user explicitly requires an uploader. Never fill with self or the depicted subject as a default."),
    exclude: z.array(personRefSchema).max(6).optional().describe("Only explicitly excluded uploaders; otherwise an empty array."),
  }).nullable().optional().describe("Use null when uploader is unrestricted. A request for someone's face does not restrict who uploaded the source."),
  outputKind: z.enum(["original", "face"]).default("original"),
}).describe("Separate people depicted from uploaders. Use names/usernames from context. A correction distinguishing face from uploads does not exclude that sender. Face output requires exactly one subject.");

export type MediaRequest = z.infer<typeof mediaRequestSchema>;
export interface ResolvedMediaRequest {
  input: MediaRequest;
  subjectUserIds: number[];
  senderUserId?: number | undefined;
  excludedSenderUserIds: number[];
  unresolved: Array<{ reference: string; candidates: Array<{ userId: number; name: string }> }>;
}

export interface MediaTaskState {
  request?: ResolvedMediaRequest;
  candidates: Set<string>;
  publicationKeys: Set<string>;
}

export interface MediaExecutionEvidence {
  outcome: "fulfilled" | "needs_clarification" | "not_found" | "pending_consent" | "failed" | "already_attempted";
  artifactId: string;
  outputKind?: MediaRequest["outputKind"];
  subjectUserIds?: number[];
  outputSource?: string;
  published: boolean;
  stage?: "validate" | "load_source" | "face_inference" | "prepare_output" | "consent" | "publication";
  stageElapsedMs?: number;
}

export function createMediaTaskState(): MediaTaskState {
  return { candidates: new Set(), publicationKeys: new Set() };
}

/** Resolve an already assigned semantic reference; never extract roles from scene-query tokens. */
export function resolveMediaRequest(input: MediaRequest, chatId: number, userId: number, graph?: EntityGraphStore): ResolvedMediaRequest {
  const entities = graph?.listEntities(chatId).filter(e => e.kind === "person" && e.telegramUserId !== undefined) ?? [];
  const unresolved: ResolvedMediaRequest["unresolved"] = [];
  const norm = (name: string) => normalizeVietnameseSearchText(name).replace(/^@+/, "").trim();
  const resolve = (ref: z.infer<typeof personRefSchema>): number | undefined => {
    if (ref.kind === "self") return userId;
    let exact = entities.filter(e => [e.id, e.username ?? "", e.canonicalName, ...e.aliases].some(alias => norm(alias) === norm(ref.name)));
    if (exact.length === 0 && graph) {
      const matches = graph.resolveEntitiesInText(chatId, ref.name);
      exact = entities.filter(e => matches.some(match => match.entity.id === e.id));
    }
    if (exact.length === 1) return exact[0]!.telegramUserId!;
    unresolved.push({ reference: ref.name, candidates: exact.map(e => ({ userId: e.telegramUserId!, name: e.canonicalName })) });
    return undefined;
  };
  const subjectUserIds = [...new Set(input.subjects.map(resolve).filter((id): id is number => id !== undefined))];
  const senderUserId = input.sender?.include ? resolve(input.sender.include) : undefined;
  const excludedSenderUserIds = (input.sender?.exclude ?? []).map(resolve).filter((id): id is number => id !== undefined);
  if (input.outputKind === "face" && subjectUserIds.length !== 1) unresolved.push({ reference: "face_requires_one_subject", candidates: [] });
  if (senderUserId !== undefined && excludedSenderUserIds.includes(senderUserId)) unresolved.push({ reference: "conflicting_sender_constraints", candidates: [] });
  return { input, subjectUserIds, senderUserId, excludedSenderUserIds, unresolved };
}
