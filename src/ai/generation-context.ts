import type { AiAction } from "./action-schema.js";
import type { TaskContext } from "./turn-context.js";

export interface AiMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Prepared by the application from an authorized sandbox image, never a model-supplied URL. */
export interface AiImageInput {
  artifactId: string;
  relativePath: string;
  mimeType: "image/jpeg";
  base64: string;
  width: number;
  height: number;
}

/** Application-owned scope, shared by primary/fallback generation and execution. */
export interface AiGenerationContext {
  taskContext?: TaskContext | undefined;
  phase: "initial" | "observation" | "authorization" | "assessment" | "final";
  messages: readonly AiMessage[];
  allowedActions: readonly AiAction["type"][];
  images?: readonly AiImageInput[];
  signal?: AbortSignal;
}
