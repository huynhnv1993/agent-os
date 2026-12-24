import type { TurnAssessment } from "../ai/turn-assessment.js";
import type { ToolGroupName } from "../ai/tool-router.js";

export function workflowRoute(turn: TurnAssessment, imageContext: boolean, tools: readonly ToolGroupName[]) {
  if (turn.recap) return "recap";
  if (imageContext || tools.includes("image_gen") || tools.includes("image_edit")) return "media";
  if (turn.intent === "uncertain") return "uncertain";
  return turn.intent === "task" && turn.workflowMatch?.route === "lookup" ? "lookup" : "default";
}
