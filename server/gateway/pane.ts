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
