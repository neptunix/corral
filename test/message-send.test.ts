import type { SessionStateFields } from "@shared/session-state";
import { describe, expect, it } from "vitest";

import { encodeMessage, mayPressEnter } from "../web/src/lib/message-send";

const herdr = (status: string): SessionStateFields => ({
  status, claudeStatus: null, waitingFor: null, registryStatus: null,
});

describe("mayPressEnter", () => {
  it("allows only a working, idle or done session", () => {
    const tones = ["working", "idle", "done", "blocked", "closing"];
    expect(tones.map((s) => mayPressEnter(herdr(s), false))).toEqual([true, true, true, false, false]);
  });

  it("refuses when the session state could not be read", () => {
    const unread: SessionStateFields = { ...herdr("blocked"), registryStatus: "read-error" };
    expect(mayPressEnter(unread, false)).toBe(false);
    expect(mayPressEnter({ ...unread, status: "idle" }, false)).toBe(false);
  });

  it("refuses at a permission prompt that herdr still reports as working", () => {
    const prompt: SessionStateFields = { ...herdr("working"), claudeStatus: "waiting", registryStatus: "ok" };
    expect(mayPressEnter(prompt, false)).toBe(false);
  });

  it("refuses without a session or with the stream down", () => {
    expect(mayPressEnter(null, false)).toBe(false);
    expect(mayPressEnter(herdr("idle"), true)).toBe(false);
  });
});

describe("encodeMessage", () => {
  const decode = (text: string, enter: boolean) => new TextDecoder().decode(encodeMessage(text, enter));
  const pasted = (body: string) => `\x1b[200~${body}\x1b[201~`;

  it("pastes one line and presses Enter after the paste", () => {
    expect(decode("run it", true)).toBe(`${pasted("run it")}\r`);
    expect(decode("run it", false)).toBe(pasted("run it"));
  });

  it("keeps three lines inside one paste", () => {
    expect(decode("a\nb\r\nc", true)).toBe(`${pasted("a\rb\rc")}\r`);
  });

  it("cannot be closed early by markers in the text", () => {
    expect(decode("a\x1b[201~b\x1b[200~c", true)).toBe(`${pasted("abc")}\r`);
  });

  it("encodes Cyrillic and emoji as UTF-8", () => {
    expect(decode("привет 🚀", true)).toBe(`${pasted("привет 🚀")}\r`);
  });
});
