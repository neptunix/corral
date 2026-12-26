// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { BOARD_KEYS, readBoard, rememberBoard } from "../web/src/lib/column-pick";
import {
  EMPTY_NEW_FORM, clearNewForm, readNewForm, writeNewForm,
} from "../web/src/lib/new-form-store";

afterEach(() => { window.sessionStorage.clear(); window.localStorage.clear(); vi.restoreAllMocks(); });

const filled = {
  title: "Суп", description: "сварить", boardId: "b1", command: { boardId: "b1", choice: "" },
};

describe("new form store", () => {
  it("keeps the form in this tab, and clears them", () => {
    writeNewForm(filled);
    expect(window.sessionStorage.getItem("corral.phone.new")).toContain("Суп");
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
    const read = () => [readBoard(BOARD_KEYS.newCard), readBoard(BOARD_KEYS.viewed)];
    expect(read()).toEqual([null, null]);
    rememberBoard(BOARD_KEYS.newCard, "b2");
    rememberBoard(BOARD_KEYS.viewed, "b3");
    expect(read()).toEqual(["b2", "b3"]);
  });

  it("never throws where storage is denied", () => {
    const deny = (): never => { throw new Error("denied"); };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(deny);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(deny);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(deny);
    expect(() => { writeNewForm(filled); clearNewForm(); rememberBoard("k", "b"); }).not.toThrow();
    expect([readNewForm(), readBoard("k")]).toEqual([EMPTY_NEW_FORM, null]);
  });
});
