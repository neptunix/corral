import { readFileSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { quote } from "shell-quote";

import { GATEWAY_CAPACITY, OPERATOR_ALLOW, OPERATOR_ASK } from "../../shared/gateway-schema.ts";
import { writeAtomic } from "../atomic-store.ts";

const HOOK_SOURCE = path.join(import.meta.dirname, "../../scripts/gateway-title-hook.mjs");
const HOOK_FILE = path.join(".claude", "title-hook.mjs");

const INSTRUCTIONS = `# Dispatcher

You are the dispatcher for the sessions on this machine.

- Work only through corral's tools.
- Leave the files above this folder alone.
- Read corral again instead of trusting an earlier answer: its state changes between messages.
- When the topic changes, suggest a new conversation.
`;

export function gatewaySettings(a: { dir: string; name: string; nodePath: string }): string {
  const prefixed = (tools: readonly string[]): string[] => tools.map((t) => `mcp__corral__${t}`);
  const command = quote([a.nodePath, path.join(a.dir, HOOK_FILE), a.name]);
  return `${JSON.stringify({
    permissions: { allow: prefixed(OPERATOR_ALLOW), ask: prefixed(OPERATOR_ASK) },
    hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command }] }] },
  }, null, 2)}\n`;
}

/** Rewrites every file; returns the folder's real path. */
export async function writeGatewayFolder(a: { dir: string; name: string; nodePath: string }): Promise<string> {
  await mkdir(path.join(a.dir, ".claude"), { recursive: true });
  const dir = await realpath(a.dir);
  writeAtomic(path.join(dir, "CLAUDE.md"), INSTRUCTIONS);
  writeAtomic(path.join(dir, HOOK_FILE), readFileSync(HOOK_SOURCE, "utf8"));
  writeAtomic(path.join(dir, ".claude", "settings.json"), gatewaySettings({ ...a, dir }));
  return dir;
}

export function launchLine(a: { spawnCommand: string; port: number }): string {
  // Without the unset, the conversations would pass for the herdr pane the server runs in.
  return "clear; unset HERDR_ENV HERDR_PANE_ID HERDR_SOCKET_PATH HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_SESSION; "
    + `CORRAL_OPERATOR=1 CORRAL_URL=http://127.0.0.1:${String(a.port)} ${a.spawnCommand} remote-control --spawn same-dir --capacity ${String(GATEWAY_CAPACITY)}`;
}

/** Call BEFORE git.start(): the board store auto-commits `add -A`. */
export function ensureGatewayGitignore(dataDir: string): void {
  const giPath = path.join(dataDir, ".gitignore");
  const line = "/gateway*";
  let content = "";
  try {
    content = readFileSync(giPath, "utf8");
  } catch {
    // absent → created below
  }
  if (content.split("\n").some((l) => l.trim() === line)) return;
  const sep = content === "" || content.endsWith("\n") ? "" : "\n";
  writeAtomic(giPath, `${content}${sep}${line}\n`);
}
