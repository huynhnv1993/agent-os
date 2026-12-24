import type { AiAction } from "../../ai/action-schema.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "./types.js";
import { handleMediaRetrievalAction } from "./media-retrieval-actions.js";

export type SearchPhotosAction = Extract<AiAction, { type: "search_photos" }>;

/** Legacy arguments remain supported; search never publishes unverified candidates. */
export async function handleSearchPhotosAction(action: SearchPhotosAction, ctx: ActionExecutionContext,
  deps: ActionHandlerDeps, state: ActionMutableState): Promise<void> {
  const start = state.observations.length;
  await handleMediaRetrievalAction({ type: "find_media", ...(action.query ? { query: action.query } : {}), limit: action.limit ?? 2,
    ...(action.members?.length ? { request: { subjects: action.members.map(name => ({ kind: "person" as const, name })),
      outputKind: ctx.mediaTask?.request?.input.outputKind ?? "original", ...(ctx.mediaTask?.request?.input.sender ? { sender: ctx.mediaTask.request.input.sender } : {}) } } : {}),
  }, ctx, deps, state);
  for (const observation of state.observations.slice(start)) observation.tool = action.type;
}
