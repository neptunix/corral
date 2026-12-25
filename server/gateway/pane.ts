import type { PaneProcesses } from "../herdr.ts";

export type PaneOwner =
  | { readonly kind: "gateway"; readonly serverPid: number }
  | { readonly kind: "shell" }
  | { readonly kind: "foreign" }
  | { readonly kind: "gone" }
  | { readonly kind: "unknown" };

/** Pane ids get reused, so ask this before adopting, hiding, typing into or stopping a pane. */
export function classifyPane(p: PaneProcesses | null, dir: string): PaneOwner {
  if (p === null) return { kind: "gone" };
  if (p.processes.length === 0) return { kind: "unknown" };
  const server = p.processes.find((x) => x.cwd === dir && x.argv.includes("remote-control"));
  if (server !== undefined) return { kind: "gateway", serverPid: server.pid };
  const [only, ...rest] = p.processes;
  if (rest.length === 0 && only?.pid === p.shellPid && only.cwd === dir) return { kind: "shell" };
  return { kind: "foreign" };
}

export type ServerScreen = "running" | "trust" | "other";

const CONNECTED = /Connected · .*\n\s*Capacity: \d+\/\d+/;
// The answered question stays on screen after a first start; only the open one has the key hint.
const TRUST_QUESTION = /Trust this folder\?[\s\S]*enter to confirm/i;

export function readScreen(text: string): ServerScreen {
  if (TRUST_QUESTION.test(text)) return "trust";
  return CONNECTED.test(text) ? "running" : "other";
}
