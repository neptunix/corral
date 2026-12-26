import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { type ConversationIo, conversationIo, endConversation, listConversations } from "../server/gateway/conversations.ts";

const fixture = z.record(z.string(), z.unknown()).parse(JSON.parse(
  readFileSync(path.join(import.meta.dirname, "fixtures/gateway/registry-conversation.json"), "utf8"),
));
const record = (over: Record<string, unknown> = {}): string => JSON.stringify({ ...fixture, ...over });
const ref = { configDirs: ["/cfg/a", "/cfg/b"], dir: "/repo/gateway", serverPid: 100 };
const file = (pid: number, cfg = "/cfg/a"): string => `${cfg}/sessions/${String(pid)}.json`;

function fakeIo(children: number[], files: Record<string, string>) {
  const signalled: number[] = [];
  const state = { table: ["    1     0", "  100     1", ...children.map((p) => `  ${String(p)}   100`)].join("\n") };
  const io: ConversationIo = {
    processTable: () => Promise.resolve(state.table),
    readRecord: (p) => {
      const text = files[p];
      return text === undefined ? Promise.reject(new Error("ENOENT")) : Promise.resolve(text);
    },
    interrupt: (pid) => { signalled.push(pid); },
  };
  return { io, files, state, signalled };
}

describe("listConversations", () => {
  it("lists the server's children whose record names the folder, from any config dir", async () => {
    const { io } = fakeIo([201, 202], {
      [file(201)]: record(),
      [file(202, "/cfg/b")]: record({ sessionId: "s2", name: "Second", nameSource: "user", status: "busy" }),
    });
    expect(await listConversations(ref, io)).toEqual([
      {
        pid: 201, sessionId: "00000000-0000-4000-8000-000000000001", title: "New conversation", busy: false,
        url: "https://claude.ai/code/session_01AAAAAAAAAAAAAAAAAAAAAA",
      },
      { pid: 202, sessionId: "s2", title: "Second", busy: true, url: "https://claude.ai/code/session_01AAAAAAAAAAAAAAAAAAAAAA" },
    ]);
  });

  it("drops dead records, other folders and other parents", async () => {
    const { io, state } = fakeIo([201], {
      [file(201)]: record({ cwd: "/repo/other" }),
      [file(202)]: record(),
      [file(300)]: record(),
    });
    state.table += "\n  300     1";
    expect(await listConversations(ref, io)).toEqual([]);
  });

  it("skips a missing or broken record without hiding the others", async () => {
    const { io } = fakeIo([201, 202, 203, 204], {
      [file(202)]: "{not json",
      [file(203)]: JSON.stringify({ cwd: "/repo/gateway" }),
      [file(204)]: record(),
    });
    expect((await listConversations(ref, io)).map((c) => c.pid)).toEqual([204]);
  });

  it.each([undefined, null, "", "../x", "a b"])("has no url for bridge id %j", async (bridgeSessionId) => {
    const { io } = fakeIo([201], { [file(201)]: record({ bridgeSessionId }) });
    expect((await listConversations(ref, io))[0]?.url).toBeNull();
  });

  it.each([undefined, null, ""])("calls the name %j a new conversation, and only busy is busy", async (name) => {
    const { io } = fakeIo([201], { [file(201)]: record({ name, nameSource: undefined, status: "waiting" }) });
    expect((await listConversations(ref, io))[0]).toMatchObject({ title: "New conversation", busy: false });
  });
});

describe("endConversation", () => {
  const id = "00000000-0000-4000-8000-000000000001";

  it("ends a process with SIGINT: SIGTERM leaves the conversation unarchived", () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    conversationIo.interrupt(201);
    expect(kill.mock.calls).toEqual([[201, "SIGINT"]]);
    kill.mockRestore();
  });

  it("signals only the named conversation", async () => {
    const { io, signalled } = fakeIo([201, 202], {
      [file(201)]: record({ sessionId: "other" }),
      [file(202)]: record(),
    });
    expect(await endConversation(ref, id, io)).toBe("ended");
    expect(signalled).toEqual([202]);
  });

  it("sends nothing once the pid is no longer the server's child", async () => {
    const { io, state, signalled } = fakeIo([201], { [file(201)]: record() });
    expect(await listConversations(ref, io)).toHaveLength(1);
    state.table = "  201     1";
    expect(await endConversation(ref, id, io)).toBe("not_found");
    expect(signalled).toEqual([]);
  });

  it("sends nothing once the record is gone", async () => {
    const { io, files, signalled } = fakeIo([201], { [file(201)]: record() });
    expect(await listConversations(ref, io)).toHaveLength(1);
    Reflect.deleteProperty(files, file(201));
    expect(await endConversation(ref, id, io)).toBe("not_found");
    expect(signalled).toEqual([]);
  });

  it("sends nothing once the pid carries another conversation", async () => {
    const { io, files, signalled } = fakeIo([201], { [file(201)]: record() });
    expect(await listConversations(ref, io)).toHaveLength(1);
    files[file(201)] = record({ sessionId: "other" });
    expect(await endConversation(ref, id, io)).toBe("not_found");
    expect(signalled).toEqual([]);
  });

  it("counts a process that vanished before the signal as not found", async () => {
    const { io } = fakeIo([201], { [file(201)]: record() });
    const failing = (code: string): ConversationIo => ({
      ...io,
      interrupt: () => { throw Object.assign(new Error(code), { code }); },
    });
    expect(await endConversation(ref, id, failing("ESRCH"))).toBe("not_found");
    await expect(endConversation(ref, id, failing("EPERM"))).rejects.toThrow("EPERM");
  });
});
