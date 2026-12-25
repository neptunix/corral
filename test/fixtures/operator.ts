import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Board, SessionLink, Task } from "@shared/board-schema.ts";
import { SessionRowSchema, type SessionRow, type Snapshot, StatuslineDataSchema } from "@shared/schema.ts";
import { z } from "zod";

import type { CorralClient } from "../../mcp/client.ts";
import { registerOperatorTools } from "../../mcp/tools/operator.ts";

export const SID = "11111111-2222-3333-4444-555555555555";
export const SID_B = "99999999-8888-7777-6666-555555555555";

export function link(over: Partial<SessionLink> = {}): SessionLink {
  return {
    env: "local", paneId: "w1:p1", tabId: "tab1", tabLabel: "alpha", workspaceId: "ws1", workspaceLabel: "repo",
    name: "alpha", cwdSnapshot: "/repo/path", sessionId: SID, ...over,
  };
}

export function card(over: Partial<Task> = {}): Task {
  return {
    id: "t_aaaaaaa", title: "Fix the thing", description: "", status: "todo", priority: null,
    sessions: [], log: [], createdAt: 1, updatedAt: 1, ...over,
  };
}

export function board(tasks: Task[] = [card()]): Board {
  return {
    id: "work", label: "Work", tasks, description: "", spawnPresets: [], defaultSpawnPresetId: null,
    columns: [{ id: "todo", label: "Todo" }, { id: "done", label: "Done", type: "closed" }],
  };
}

export function row(over: Partial<SessionRow> = {}, email: string | null = null): SessionRow {
  const statusline = email === null ? null : StatuslineDataSchema.parse({
    v: 1, captured_at: 1, session_id: SID, account: { uuid: null, email, org: null, tier: null }, model: null, model_id: null,
    ctx: { pct: null, tokens: null, window: null }, cost: { usd: null, lines_added: null, lines_removed: null },
    rate: { five_hour: null, seven_day: null }, effort: null, thinking: null, cc_version: null,
  });
  return SessionRowSchema.parse({
    env: "local", paneId: "w1:p1", status: "idle", agent: "claude", cwd: "/repo/path", tab: "alpha", workspace: "repo",
    sessionId: SID, statusline, ...over,
  });
}

export function snapshot(sessions: SessionRow[] = []): Snapshot {
  return { envs: { local: { reachable: true }, other: { reachable: false } }, sessions };
}

export function stub(over: Partial<CorralClient> = {}): CorralClient {
  const unused = async (): Promise<never> => { throw new Error("unused"); };
  return {
    whoami: unused, attention: async () => ({}), state: async () => snapshot(), boards: async () => [board()],
    board: async () => board(), appendLog: unused, createTask: unused, editTask: unused, attach: unused,
    spawn: unused, closeSession: unused, spawnTargets: async () => ["app"], readPane: unused, resumeSession: unused,
    ...over,
  };
}

const ContentSchema = z.array(z.object({ text: z.string() }));

export async function connect(client: CorralClient) {
  const server = new McpServer({ name: "corral-test", version: "0" });
  registerOperatorTools(server, client);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const mcp = new Client({ name: "t", version: "0" });
  await mcp.connect(a);
  return {
    mcp,
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const res = await mcp.callTool({ name, arguments: args });
      return { isError: res.isError === true, text: ContentSchema.parse(res.content).map((c) => c.text).join("\n") };
    },
  };
}
