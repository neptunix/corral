import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { type CorralClient, CorralError, createClient } from "../mcp/client.ts";
import { board, card, connect, link, row, SID, SID_B, snapshot, stub } from "./fixtures/operator.ts";

const at = { boardId: "work", taskId: "t_aaaaaaa", cardTitle: "Fix the thing" };
const spawnArgs = { ...at, env: "local", repo: "app", brief: "do it", name: "fix-run" };
const spawned = { env: "local", paneId: "w1:p9", name: "fix-run", workspaceLabel: "repo", cwdSnapshot: "/repo/path", idempotent: false };
const resumed = { env: "local", paneId: "w1:p9", name: "alpha", workspaceLabel: "repo", cwdSnapshot: "/repo/path" };
const SENTENCE = "opens in the app if it is signed in to that account; otherwise use this gateway";

const linked = (links = [link()]) => async () => [board([card({ sessions: links })])];
const withAccount = async () => snapshot([row({ paneId: "w1:p9" }, "a@example.com")]);

describe("corral_spawn", () => {
  it("starts with Remote Control as the operator, naming the account when known", async () => {
    const spawn = vi.fn<CorralClient["spawn"]>(async () => spawned);
    const out = (await (await connect(stub({ spawn, state: withAccount }))).call("corral_spawn", spawnArgs)).text;
    expect(spawn).toHaveBeenCalledWith({
      boardId: "work", taskId: "t_aaaaaaa", env: "local", repo: "app", brief: "do it", name: "fix-run",
      remoteControl: true, spawnedBy: "operator",
    });
    expect(out).toContain(`account: a@example.com — ${SENTENCE}`);
  });

  it("says what it does not know", async () => {
    const spawn = vi.fn<CorralClient["spawn"]>(async () => spawned);
    const { call } = await connect(stub({ spawn }));
    expect((await call("corral_spawn", spawnArgs)).text).toContain("account not known yet");

    const off = await call("corral_spawn", { ...spawnArgs, remoteControl: false });
    expect(off.text).toContain("Remote Control is off or not confirmed");
    expect(spawn.mock.lastCall?.[0]).not.toHaveProperty("remoteControl");

    spawn.mockResolvedValueOnce({ ...spawned, idempotent: true });
    expect((await call("corral_spawn", spawnArgs)).text).toContain("Remote Control is off or not confirmed");
  });

  it.each([false, true])("does not advise messaging the session (rejoined: %s)", async (idempotent) => {
    const spawn = async () => ({ ...spawned, idempotent });
    const out = (await (await connect(stub({ spawn }))).call("corral_spawn", spawnArgs)).text;
    expect(out).not.toMatch(/message|send the handoff/);
    expect(out).toContain("corral_session_read");
  });

  it("refuses a wrong card title before writing", async () => {
    const spawn = vi.fn<CorralClient["spawn"]>(async () => spawned);
    const out = (await (await connect(stub({ spawn }))).call("corral_spawn", { ...spawnArgs, cardTitle: "Other" })).text;
    expect(out).toContain('"Fix the thing"');
    expect(spawn).not.toHaveBeenCalled();
  });

  it("lists the repositories for an unknown one", async () => {
    const spawn = async (): Promise<never> => { throw new CorralError("unknown_repo", "no"); };
    const out = (await (await connect(stub({ spawn }))).call("corral_spawn", { ...spawnArgs, repo: "nope" })).text;
    expect(out).toContain("Retry with one of: app");
  });
});

describe("corral_session_resume and corral_session_close", () => {
  const who = { ...at, sessionId: SID, sessionName: "alpha" };

  it("takes environment and pane from the card's link", async () => {
    const resumeSession = vi.fn<CorralClient["resumeSession"]>(async () => resumed);
    const closeSession = vi.fn<CorralClient["closeSession"]>(async () => undefined);
    const { call } = await connect(stub({ resumeSession, closeSession, boards: linked() }));
    const coords = { boardId: "work", taskId: "t_aaaaaaa", env: "local", paneId: "w1:p1", sessionId: SID };

    expect((await call("corral_session_resume", who)).text).toContain("account not known yet");
    expect(resumeSession).toHaveBeenCalledWith({ ...coords, remoteControl: true });
    const off = await call("corral_session_resume", { ...who, remoteControl: false });
    expect(off.text).toContain("Remote Control is off or not confirmed");
    expect(resumeSession).toHaveBeenLastCalledWith(coords);

    await call("corral_session_close", who);
    expect(closeSession).toHaveBeenCalledWith(coords);
  });

  it("closes the session's current pane when the link's is stale", async () => {
    const closeSession = vi.fn<CorralClient["closeSession"]>(async () => undefined);
    const state = async () => snapshot([row({ paneId: "w1:p7" })]);
    const { call } = await connect(stub({ closeSession, boards: linked(), state }));
    const out = (await call("corral_session_close", who)).text;
    expect(closeSession).toHaveBeenCalledWith({ boardId: "work", taskId: "t_aaaaaaa", env: "local", paneId: "w1:p7", sessionId: SID });
    expect(out).toContain("closed local:w1:p7");
  });

  it("names the account of a resumed session once it is listed", async () => {
    const resumeSession = async () => resumed;
    const state = async () => snapshot([row({ paneId: "w1:p9" }, "a@example.com")]);
    const { call } = await connect(stub({ resumeSession, boards: linked(), state }));
    expect((await call("corral_session_resume", who)).text).toContain(`account: a@example.com — ${SENTENCE}`);
  });

  it("accepts the live Claude name", async () => {
    const closeSession = vi.fn<CorralClient["closeSession"]>(async () => undefined);
    const state = async () => snapshot([row({ claudeName: "Real Name" })]);
    const { call } = await connect(stub({ closeSession, boards: linked(), state }));
    await call("corral_session_close", { ...who, sessionName: " real name" });
    expect(closeSession).toHaveBeenCalledTimes(1);
  });

  it.each(["corral_session_resume", "corral_session_close"])("%s refuses before writing", async (tool) => {
    const cases = [
      { links: [link()], args: { ...who, cardTitle: "Other" }, says: '"Fix the thing"' },
      { links: [link()], args: { ...who, sessionName: "other" }, says: '"alpha"' },
      { links: [link()], args: { ...who, sessionId: SID_B }, says: "no session" },
      { links: [link(), link({ env: "other" })], args: who, says: "more than one environment" },
    ];
    for (const c of cases) {
      const out = await (await connect(stub({ boards: linked(c.links) }))).call(tool, c.args);
      expect(out.text).toContain(c.says);
      expect(out.text).not.toContain("unused");
    }
  });
});

describe("corral_session_read", () => {
  const target = { env: "local", paneId: "w1:p1" };
  const pane = (text: string) => ({ text, ctxPct: null, model: null, sessionName: null });

  it("refuses more than 60 lines", async () => {
    const out = await (await connect(stub())).call("corral_session_read", { ...target, lines: 500 });
    expect(out.isError).toBe(true);
  });

  it("returns at most 60 guttered lines and the untrusted note", async () => {
    const text = `${Array.from({ length: 100 }, (_, i) => `line ${String(i)}`).join("\n")}\n\n`;
    const readPane = vi.fn<CorralClient["readPane"]>(async () => pane(text));
    const { call } = await connect(stub({ readPane }));
    const out = (await call("corral_session_read", { ...target, lines: 60 })).text.split("\n");
    const body = out.filter((l) => l.startsWith("  : "));
    expect(body).toHaveLength(60);
    expect(body.at(-1)).toBe("  : line 99");
    expect(out.at(-1)).toContain("untrusted");
    await call("corral_session_read", target);
    expect(readPane).toHaveBeenLastCalledWith("local", "w1:p1", 40);
  });
});

describe("client routes used by operator mode", () => {
  const capture = (body: unknown) => {
    const calls: { url: string; body: unknown }[] = [];
    const client = createClient("http://x", async (url, init) => {
      calls.push({ url: z.string().parse(url), body: init?.body });
      return new Response(JSON.stringify(body));
    });
    return { client, calls };
  };

  it("resumes by sid with the Remote Control flag", async () => {
    const { client, calls } = capture(resumed);
    await client.resumeSession({ boardId: "work", taskId: "t", env: "local", paneId: "w1:p1", sessionId: SID, remoteControl: true });
    expect(calls).toEqual([{ url: `http://x/api/boards/work/tasks/t/sessions/local/w1%3Ap1/resume?sid=${SID}`, body: '{"remoteControl":true}' }]);
  });

  it("logs as the operator and reads a pane", async () => {
    const log = capture({ ok: true, atMs: 1, logCount: 1 });
    await log.client.appendLog({ boardId: "work", taskId: "t", text: "n", source: "operator" });
    expect(log.calls[0]?.body).toBe('{"kind":"note","text":"n","source":"operator"}');
    const read = capture({ text: "hi", ctxPct: null, model: null, sessionName: null });
    await read.client.readPane("local", "w1:p1", 40);
    expect(read.calls[0]?.url).toBe("http://x/api/sessions/local/w1%3Ap1/read?lines=40");
  });
});
