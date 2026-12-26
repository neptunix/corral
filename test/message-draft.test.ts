// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { draftKey, readDraft, writeDraft } from "../web/src/lib/message-draft";

afterEach(() => { window.sessionStorage.clear(); vi.restoreAllMocks(); });

describe("message draft", () => {
  it("is kept per environment and session id", () => {
    writeDraft(draftKey("local", "s1"), "привет\nагент");
    expect(readDraft(draftKey("local", "s1"))).toBe("привет\nагент");
    expect(readDraft(draftKey("local", "s2"))).toBe("");
    expect(readDraft(draftKey("other", "s1"))).toBe("");
  });

  it("removes the draft once the text is empty", () => {
    const key = draftKey("local", "s1");
    writeDraft(key, "x");
    writeDraft(key, "");
    expect(window.sessionStorage.length).toBe(0);
  });

  it("stores nothing without a session id", () => {
    const key = draftKey("local", null);
    expect(key).toBeNull();
    writeDraft(key, "x");
    expect(window.sessionStorage.length).toBe(0);
    expect(readDraft(key)).toBe("");
  });

  it("reads anything malformed as empty", () => {
    const key = draftKey("local", "s1");
    writeDraft(key, "x");
    const stored = window.sessionStorage.key(0) ?? "";
    for (const raw of ["not json", "7"]) {
      window.sessionStorage.setItem(stored, raw);
      expect(readDraft(key)).toBe("");
    }
  });

  it("never throws where storage is denied", () => {
    const deny = (): never => { throw new Error("denied"); };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(deny);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(deny);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(deny);
    const key = draftKey("local", "s1");
    expect(() => { writeDraft(key, "x"); writeDraft(key, ""); }).not.toThrow();
    expect(readDraft(key)).toBe("");
  });
});
