import type { AiAction } from "./action-schema.js";

export const ADMIN_ONLY_ACTIONS = new Set<AiAction["type"]>([
  "add_rule", "delete_rule", "add_memory", "set_group_alias", "mute_group", "unmute_group", "set_chat_mode",
  "create_job", "delete_job", "list_dir", "read_file", "write_file", "inspect_member", "inspect_group",
  "record_decision", "close_decision",
]);
