// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import {
  clampScrollSpeed, readTerminalPrefs, writeTerminalPrefs,
  SCROLL_SPEED_DEFAULT, SCROLL_SPEED_MAX, SCROLL_SPEED_MIN,
} from "../web/src/lib/terminal-prefs";

const KEY = "corral.terminal.prefs";

afterEach(() => {
  window.localStorage.clear();
});

describe("terminal prefs — scroll speed clamp", () => {
  // Below 1 would mean emitting fewer wheel events than arrived — swallowing scrolls outright.
  it("never returns a value below the minimum", () => {
    expect(clampScrollSpeed(0)).toBe(SCROLL_SPEED_MIN);
    expect(clampScrollSpeed(-5)).toBe(SCROLL_SPEED_MIN);
  });

  it("caps at the maximum", () => {
    expect(clampScrollSpeed(1000)).toBe(SCROLL_SPEED_MAX);
  });

  it("passes an in-range whole number through untouched", () => {
    expect(clampScrollSpeed(4)).toBe(4);
  });

  // The value is a repeat count, so halves have no meaning downstream.
  it("rounds a fractional value", () => {
    expect(clampScrollSpeed(4.4)).toBe(4);
    expect(clampScrollSpeed(4.6)).toBe(5);
  });

  it("falls back to the default on NaN and Infinity", () => {
    expect(clampScrollSpeed(Number.NaN)).toBe(SCROLL_SPEED_DEFAULT);
    expect(clampScrollSpeed(Number.POSITIVE_INFINITY)).toBe(SCROLL_SPEED_DEFAULT);
  });
});

describe("terminal prefs — round trip", () => {
  it("reads back what was written", () => {
    writeTerminalPrefs({ scrollSpeed: 5 });
    expect(readTerminalPrefs().scrollSpeed).toBe(5);
  });

  // A record from a build that predates the field must still parse — a failed parse would reset the
  // scroll speed along with it.
  it("keeps the chosen input mode beside an older record's values", () => {
    window.localStorage.setItem("corral.terminal.prefs", JSON.stringify({ scrollSpeed: 7, keyBarHidden: true }));
    writeTerminalPrefs({ inputMode: "direct" });
    expect(readTerminalPrefs()).toEqual({ scrollSpeed: 7, keyBarHidden: true, inputMode: "direct" });
  });

  it("reads a record saved before keyBarHidden existed without losing the scroll speed", () => {
    window.localStorage.setItem(KEY, JSON.stringify({ scrollSpeed: 7 }));
    expect(readTerminalPrefs()).toEqual({ scrollSpeed: 7, keyBarHidden: false, inputMode: "message" });
  });

  // Each writer sends only its own field; the other one has to survive.
  it("merges a one-field write over what is stored", () => {
    writeTerminalPrefs({ scrollSpeed: 7 });
    writeTerminalPrefs({ keyBarHidden: true });
    expect(readTerminalPrefs()).toEqual({ scrollSpeed: 7, keyBarHidden: true, inputMode: "message" });
    writeTerminalPrefs({ scrollSpeed: 3 });
    expect(readTerminalPrefs()).toEqual({ scrollSpeed: 3, keyBarHidden: true, inputMode: "message" });
  });

  // Private-mode Safari throws from the accessors themselves, so the whole object is replaced here —
  // spying on the methods of jsdom's Storage does not actually intercept them.
  it("survives a browser that denies storage access", () => {
    const original = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: () => { throw new Error("SecurityError"); },
        setItem: () => { throw new Error("QuotaExceededError"); },
      },
    });
    try {
      expect(() => { writeTerminalPrefs({ scrollSpeed: 4 }); }).not.toThrow();
      expect(readTerminalPrefs().scrollSpeed).toBe(SCROLL_SPEED_DEFAULT);
    } finally {
      if (original !== undefined) Object.defineProperty(window, "localStorage", original);
    }
  });
});

describe("terminal prefs — untrusted storage", () => {
  it("returns the default when nothing is stored", () => {
    expect(readTerminalPrefs().scrollSpeed).toBe(SCROLL_SPEED_DEFAULT);
  });

  it("falls back to the default on unparseable JSON", () => {
    window.localStorage.setItem(KEY, "{not json");
    expect(readTerminalPrefs().scrollSpeed).toBe(SCROLL_SPEED_DEFAULT);
  });

  it("falls back to the default when the stored value is not an object", () => {
    window.localStorage.setItem(KEY, '"fast"');
    expect(readTerminalPrefs().scrollSpeed).toBe(SCROLL_SPEED_DEFAULT);
  });

  it("replaces a non-numeric speed with the default", () => {
    window.localStorage.setItem(KEY, JSON.stringify({ scrollSpeed: "fast" }));
    expect(readTerminalPrefs().scrollSpeed).toBe(SCROLL_SPEED_DEFAULT);
  });

  // A hand-edited or older-build value must not reach the wheel shim unclamped.
  it("clamps an out-of-range stored speed", () => {
    window.localStorage.setItem(KEY, JSON.stringify({ scrollSpeed: 0 }));
    expect(readTerminalPrefs().scrollSpeed).toBe(SCROLL_SPEED_MIN);
    window.localStorage.setItem(KEY, JSON.stringify({ scrollSpeed: 99 }));
    expect(readTerminalPrefs().scrollSpeed).toBe(SCROLL_SPEED_MAX);
  });
});
