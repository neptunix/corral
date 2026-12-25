import { OPERATOR_ALLOW, OPERATOR_ASK } from "@shared/gateway-schema.ts";
import { describe, expect, it, vi } from "vitest";

import type { CorralClient } from "../mcp/client.ts";
import { createOperatorIdentity, isOperator } from "../mcp/identity.ts";
import { OPERATOR_ORIENTATION } from "../mcp/orientation.ts";
import { board, card, connect, link, row, SID, SID_B, snapshot, stub } from "./fixtures/operator.ts";
import { fleetHandler } from "../mcp/tools/fleet.ts";

const TOOLS = [
  "corral_board_read", "corral_fleet", "corral_overview", "corral_session_close", "corral_session_read",
  "corral_session_resume", "corral_spawn", "corral_task_close", "corral_task_create", "corral_task_log",
  "corral_task_read", "corral_task_update",
];
const at = { boardId: "work", taskId: "t_aaaaaaa" };
const task = { ...card(), descriptionRev: "0123456789ab" };

describe("operator mode selection", () => {
  it("is exactly CORRAL_OPERATOR=1, pane or not", () => {
    expect(isOperator({ CORRAL_OPERATOR: "1", HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1" })).toBe(true);
    expect(isOperator({ CORRAL_OPERATOR: "0" })).toBe(false);
    expect(isOperator({})).toBe(false);
  });

  it("has no identity to default to", async () => {
    await expect(createOperatorIdentity().load()).rejects.toThrow("operator");
    await expect(createOperatorIdentity().requireCard()).rejects.toThrow("operator");
  });
});

describe("operator tool list", () => {
  it("offers exactly the twelve tools, each refusing an unknown argument", async () => {
    const { mcp, call } = await connect(stub());
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS);
    for (const t of tools) {
      const res = await call(t.name, { card_id: "t_c2c2c2c" });
      expect(res.isError, t.name).toBe(true);
      expect(res.text, t.name).toContain("card_id");
    }
  });

  it("splits every tool into allow or ask", () => {
    expect([...OPERATOR_ALLOW, ...OPERATOR_ASK].sort()).toEqual(TOOLS);
    expect([...OPERATOR_ASK].sort()).toEqual(["corral_session_close", "corral_session_resume", "corral_spawn", "corral_task_close"]);
  });

  it("names only existing tools in the orientation", () => {
    const named = OPERATOR_ORIENTATION.match(/corral_[a-z_]+/g) ?? [];
    expect(named).toContain("corral_overview");
    for (const n of named) expect(TOOLS).toContain(n);
  });
});

describe("corral_overview", () => {
  it("prints boards with column ids and every environment with reachability and repositories", async () => {
    const spawnTargets = async (env: string) => {
      if (env === "other") throw new Error("ssh timeout");
      return ["app", "docs"];
    };
    const out = (await (await connect(stub({ spawnTargets }))).call("corral_overview")).text;
    expect(out).toContain('work  "Work"  columns: todo, done (closed)');
    expect(out).toMatch(/local {2}repos: app, docs/);
    expect(out).toMatch(/other {2}\(unreachable\) {2}repos: could not be read/);
  });
});

describe("card writes", () => {
  it("creates a card without any creator coordinates", async () => {
    const createTask = vi.fn<CorralClient["createTask"]>(async () => task);
    const { call } = await connect(stub({ createTask }));
    expect((await call("corral_task_create", { boardId: "work", title: "New" })).text).toContain("created work/t_aaaaaaa");
    expect(createTask).toHaveBeenCalledWith({ boardId: "work", title: "New" });
    expect((await call("corral_task_create", { boardId: "nope", title: "New" })).text).toContain("boards: work");
  });

  it("logs as the operator", async () => {
    const appendLog = vi.fn<CorralClient["appendLog"]>(async () => ({ ok: true, atMs: 1, logCount: 2 }));
    const { call } = await connect(stub({ appendLog }));
    expect((await call("corral_task_log", { ...at, text: " decided " })).text).toContain("holds 2 entries");
    expect(appendLog).toHaveBeenCalledWith({ ...at, text: "decided", source: "operator" });
  });

  it("refuses to update into a closing column and names corral_task_close", async () => {
    const editTask = vi.fn<CorralClient["editTask"]>(async () => task);
    const { call } = await connect(stub({ editTask }));
    expect((await call("corral_task_update", { ...at, status: "done" })).text).toContain("corral_task_close");
    expect(editTask).not.toHaveBeenCalled();
    await call("corral_task_update", { ...at, title: "Better" });
    expect(editTask).toHaveBeenCalledWith({ ...at, patch: { title: "Better" } });
  });

  it.each([
    { name: "a dead link with no id is not live", pane: "w1:p2", listed: false },
    { name: "a link not yet given its id is live on its pane", pane: "w1:p1", listed: true },
  ])("task_close: $name", async ({ pane, listed }) => {
    const cards = [board([card({ sessions: [link({ paneId: pane, sessionId: null })] })])];
    const editTask = async () => ({ ...task, status: "done" });
    const state = async () => snapshot([row({ sessionId: null })]);
    const { call } = await connect(stub({ editTask, boards: async () => cards, state }));
    const out = (await call("corral_task_close", { ...at, cardTitle: "Fix the thing", status: "done" })).text;
    expect(out.includes("still live")).toBe(listed);
  });

  it("closes a card only into a closing column, under its real title, listing live sessions", async () => {
    const editTask = vi.fn<CorralClient["editTask"]>(async () => ({ ...task, status: "done" }));
    const cards = [board([card({ sessions: [link(), link({ paneId: "w1:p2", sessionId: SID_B, name: "gone" })] })])];
    const { call } = await connect(stub({ editTask, boards: async () => cards, state: async () => snapshot([row()]) }));

    const wrong = await call("corral_task_close", { ...at, cardTitle: "Other", status: "done" });
    expect(wrong.text).toContain('"Fix the thing"');
    expect((await call("corral_task_close", { ...at, cardTitle: "Fix the thing", status: "todo" })).text).toContain("not a closing column");
    expect(editTask).not.toHaveBeenCalled();

    const out = (await call("corral_task_close", { ...at, cardTitle: "  fix THE thing ", status: "done" })).text;
    expect(editTask).toHaveBeenCalledWith({ ...at, patch: { status: "done" } });
    expect(out).toContain("sessions still live on this card:");
    expect(out).not.toContain("sessions on this card:");
    expect(out).toContain(`sid:${SID}`);
    expect(out).not.toContain(SID_B);
  });
});

describe("corral_task_read", () => {
  it("lists the card's sessions, live and closed, with their ids", async () => {
    const cards = board([card({ sessions: [link(), link({ paneId: "w1:p2", sessionId: SID_B, name: "gone" })] })]);
    const state = async () => snapshot([row({ claudeName: "real-name" }, "a@example.com")]);
    const { call } = await connect(stub({ boards: async () => [cards], board: async () => cards, state }));
    const out = (await call("corral_task_read", at)).text;
    expect(out).toContain("card: work/t_aaaaaaa");
    expect(out).toMatch(new RegExp(`alpha {2}\\(as claude: real-name\\) {2}local:w1:p1 {2}idle {2}sid:${SID} {2}account: a@example\\.com`));
    expect(out).toMatch(new RegExp(`gone {2}local:w1:p2 {2}closed {2}sid:${SID_B}`));
  });
});

describe("corral_fleet in pane mode", () => {
  it("prints the row without a session id", async () => {
    const client = stub({ state: async () => snapshot([row({ claudeName: "alpha" }, "a@example.com")]), boards: async () => [] });
    const out = await fleetHandler({ client, identity: createOperatorIdentity() }, {});
    expect(out.split("\n")[0]).toBe("local  alpha  w1:p1  idle  —  —  [unassigned]");
  });
});

describe("corral_fleet in operator mode", () => {
  const state = async () => snapshot([row({ claudeName: "alpha" }, "a@example.com")]);

  it("prints every known account and session id", async () => {
    const out = (await (await connect(stub({ state }))).call("corral_fleet")).text;
    expect(out).toContain("account: a@example.com");
    expect(out).toContain(`sid:${SID}`);
  });

  it("refuses an unknown environment with the known ones", async () => {
    const out = (await (await connect(stub({ state }))).call("corral_fleet", { env: "nope" })).text;
    expect(out).toContain('no environment "nope"');
    expect(out).toContain("local, other");
  });
});
