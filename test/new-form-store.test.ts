// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { readBoard, rememberBoard } from "../web/src/lib/column-pick";
import {
  EMPTY_NEW_FORM, clearNewForm, readNewBoard, readNewForm, rememberNewBoard, writeNewForm,
} from "../web/src/lib/new-form-store";

afterEach(() => { window.sessionStorage.clear(); window.localStorage.clear(); vi.restoreAllMocks(); });

const filled = {
  title: "Суп", description: "сварить", boardId: "b1", createdTaskId: "t1",
  saved: { title: "Суп", description: "сварить" },
  command: { boardId: "b1", choice: "" }, pending: "spawn" as const,
};

describe("new form store", () => {
  it("keeps the form and the card id in this tab, and clears them", () => {
    writeNewForm(filled);
    expect(window.sessionStorage.getItem("corral.phone.new")).toContain("t1");
    expect(readNewForm()).toEqual(filled);
    clearNewForm();
    expect(readNewForm()).toEqual(EMPTY_NEW_FORM);
  });

  it("reads anything malformed as an empty form", () => {
    for (const raw of ["not json", "7", JSON.stringify({ title: 3 })]) {
      window.sessionStorage.setItem("corral.phone.new", raw);
      expect(readNewForm()).toEqual(EMPTY_NEW_FORM);
    }
  });

  it("remembers the board of New and of Board on this device", () => {
    expect([readNewBoard(), readBoard()]).toEqual([null, null]);
    rememberNewBoard("b2");
    rememberBoard("b3");
    expect([readNewBoard(), readBoard()]).toEqual(["b2", "b3"]);
    window.localStorage.setItem("corral.phone.board", "{");
    expect(readBoard()).toBeNull();
  });

  it("never throws where storage is denied", () => {
    const deny = (): never => { throw new Error("denied"); };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(deny);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(deny);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(deny);
    expect(() => { writeNewForm(filled); clearNewForm(); rememberNewBoard("b"); rememberBoard("b"); }).not.toThrow();
    expect([readNewForm(), readNewBoard(), readBoard()]).toEqual([EMPTY_NEW_FORM, null, null]);
  });
});
