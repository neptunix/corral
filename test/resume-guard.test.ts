import { describe, expect, it } from "vitest";

import { createResumeGuard, RESUME_HOLD_MS } from "../server/resume-guard.ts";

describe("createResumeGuard", () => {
  it("refuses a second claim until the key is released", () => {
    const guard = createResumeGuard();
    expect(guard.claim("local", "s1")).toBe(true);
    expect(guard.claim("local", "s1")).toBe(false);
    expect(guard.isHeld("local", "s1")).toBe(true);
    guard.release("local", "s1");
    expect(guard.isHeld("local", "s1")).toBe(false);
    expect(guard.claim("local", "s1")).toBe(true);
  });

  it("lets a claim expire after the hold window", () => {
    let clock = 1_000_000;
    const guard = createResumeGuard(() => clock);
    expect(RESUME_HOLD_MS).toBe(120_000);
    guard.claim("local", "s1");
    clock += RESUME_HOLD_MS - 1;
    expect(guard.claim("local", "s1")).toBe(false);
    clock += 1;
    expect(guard.claim("local", "s1")).toBe(true);
  });

  it("keys by environment as well as session", () => {
    const guard = createResumeGuard();
    guard.claim("local", "s1");
    expect(guard.claim("other", "s1")).toBe(true);
    expect(guard.claim("local", "s2")).toBe(true);
  });
});
