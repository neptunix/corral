import { type GatewayConversation, type GatewayPhase, NEW_CONVERSATION } from "@shared/gateway-schema";

export const PHASE_WORD: Record<GatewayPhase, string> = {
  off: "Off", starting: "Starting…", waiting: "Needs one answer", running: "Running", not_working: "Not working",
};

export const HOLLOW_DOT = "border-[1.5px] border-muted-foreground";

export const PHASE_DOT: Record<GatewayPhase, string> = {
  off: HOLLOW_DOT,
  starting: "bg-muted-foreground animate-pulse motion-reduce:animate-none",
  waiting: "bg-warning",
  running: "bg-success",
  not_working: "bg-destructive",
};

export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

const rank = (c: GatewayConversation): number => {
  if (c.title === NEW_CONVERSATION) return 2;
  return c.busy ? 0 : 1;
};

export function sortConversations(list: readonly GatewayConversation[]): GatewayConversation[] {
  return [...list].sort((a, b) => rank(a) - rank(b));
}

export function allUnused(list: readonly GatewayConversation[]): boolean {
  return list.every((c) => c.title === NEW_CONVERSATION);
}
