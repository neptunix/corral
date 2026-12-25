// Bare tool names of operator mode; the gateway folder's permission rules are written from them.
export const OPERATOR_ALLOW: readonly string[] = [
  "corral_overview", "corral_board_read", "corral_task_read", "corral_fleet", "corral_session_read",
  "corral_task_create", "corral_task_update", "corral_task_log",
];
export const OPERATOR_ASK: readonly string[] = [
  "corral_task_close", "corral_spawn", "corral_session_resume", "corral_session_close",
];
