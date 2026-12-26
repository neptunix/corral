import { z } from "zod";

// Bare tool names of operator mode; the gateway folder's permission rules are written from them.
export const OPERATOR_ALLOW: readonly string[] = [
  "corral_overview", "corral_board_read", "corral_task_read", "corral_fleet", "corral_session_read",
  "corral_task_create", "corral_task_update", "corral_task_log",
];
export const OPERATOR_ASK: readonly string[] = [
  "corral_task_close", "corral_spawn", "corral_session_resume", "corral_session_close",
];

export const GATEWAY_CAPACITY = 8;

/** Title of a conversation without a name of its own. */
export const NEW_CONVERSATION = "New conversation";

export const GatewayPhaseSchema = z.enum(["off", "starting", "waiting", "running", "not_working"]);
export type GatewayPhase = z.infer<typeof GatewayPhaseSchema>;

export const GatewayConversationSchema = z.object({
  sessionId: z.string(),
  title: z.string(),
  busy: z.boolean(),
  url: z.string().nullable(),
});
export type GatewayConversation = Readonly<z.infer<typeof GatewayConversationSchema>>;

export const GatewayStatusSchema = z.object({
  enabled: z.boolean(),
  env: z.string().nullable(),
  envs: z.array(z.object({ id: z.string(), label: z.string() })),
  name: z.string(),
  phase: GatewayPhaseSchema,
  paneId: z.string().nullable(),
  detail: z.string(),
  nextAttemptAt: z.number().nullable(),
  capacity: z.number(),
  conversations: z.array(GatewayConversationSchema),
});
export type GatewayStatus = Readonly<z.infer<typeof GatewayStatusSchema>>;
