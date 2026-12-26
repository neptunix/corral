// @vitest-environment jsdom
import type { Column } from "@shared/board-schema";
import { afterEach, describe, expect, it } from "vitest";

import { pickColumn, readColumn, rememberColumn } from "../web/src/lib/column-pick";

const COLUMNS: readonly Column[] = [
  { id: "done", label: "Done", type: "closed" },
  { id: "todo", label: "Todo", type: "to-do" },
  { id: "doing", label: "Doing", type: "in-progress" },
  { id: "blocked", label: "Blocked", type: "in-progress" },
];

afterEach(() => { window.localStorage.clear(); });

describe("pickColumn", () => {
  it("takes the remembered column while it exists", () => {
    expect(pickColumn(COLUMNS, "done")).toBe("done");
  });

  it("falls back to the first in-progress column", () => {
    expect(pickColumn(COLUMNS, "gone")).toBe("doing");
    expect(pickColumn(COLUMNS, null)).toBe("doing");
  });

  it("then to the default column, and to null without columns", () => {
    expect(pickColumn(COLUMNS.slice(0, 2), null)).toBe("todo");
    expect(pickColumn([], "todo")).toBeNull();
  });
});

describe("remembered column", () => {
  it("is kept per board", () => {
    rememberColumn("b1", "todo");
    rememberColumn("b2", "done");
    expect([readColumn("b1"), readColumn("b2"), readColumn("b3")]).toEqual(["todo", "done", null]);
  });

  it("ignores a stored value of another shape", () => {
    for (const raw of ["not json", "[1]", JSON.stringify({ b1: 5 })]) {
      window.localStorage.setItem("corral.phone.column", raw);
      expect(readColumn("b1")).toBeNull();
    }
  });
});
