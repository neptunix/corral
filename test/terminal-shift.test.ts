import { describe, expect, it } from "vitest";

import { terminalShift } from "../web/src/lib/terminal-shift";

describe("terminalShift", () => {
  it("is 0 while the output ends above the visible bottom", () => {
    expect([terminalShift(120, 400), terminalShift(400, 400)]).toEqual([0, 0]);
  });

  it("is the overlap once the output runs below it", () => {
    expect(terminalShift(640, 400)).toBe(240);
  });
});
