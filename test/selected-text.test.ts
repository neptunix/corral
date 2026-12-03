// @vitest-environment jsdom
import { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";

import { selectedText } from "../web/src/lib/copy-selection";

const write = (t: Terminal, s: string): Promise<void> => new Promise((r) => { t.write(s, r); });
const all = (t: Terminal, rows: number): string =>
  selectedText(t.buffer.active, { start: { x: 0, y: 0 }, end: { x: t.cols, y: rows - 1 } }, t.cols);

describe("selectedText", () => {
  it("joins a row the terminal autowrapped", async () => {
    const t = new Terminal({ cols: 10, rows: 3 });
    await write(t, "abcdefghijklm\r\nn");
    expect(all(t, 3)).toBe("abcdefghijklm\nn");
  });

  it("keeps a space that falls at the wrap column", async () => {
    const t = new Terminal({ cols: 10, rows: 2 });
    await write(t, "aaaa bbbb cccc");
    expect(all(t, 2)).toBe("aaaa bbbb cccc");
  });

  it("joins an autowrap that ends on a wide character", async () => {
    const t = new Terminal({ cols: 10, rows: 2 });
    await write(t, "aaaaaaaa中文");
    expect(all(t, 2)).toBe("aaaaaaaa中文");
  });

  it("joins an autowrap where a wide character did not fit in the last column", async () => {
    const t = new Terminal({ cols: 10, rows: 2 });
    await write(t, "aaaaaaaaa中文");
    expect(all(t, 2)).toBe("aaaaaaaaa中文");
  });

  it("ignores a wrap mark left stale by a resize and repaint", async () => {
    const t = new Terminal({ cols: 30, rows: 3 });
    await write(t, "aaaa bbbb cccc dddd eeee ffff\r\nnext");
    t.resize(20, 3);
    // The app repaints for the new width: cursor to each row, text, erase to the right.
    const rows = ["aaaa bbbb cccc dddd", "eeee ffff", "next"];
    await write(t, rows.map((r, i) => `\x1b[${String(i + 1)};1H${r}\x1b[K`).join(""));
    expect(t.buffer.active.getLine(1)?.isWrapped).toBe(true);
    expect(all(t, 3)).toBe("aaaa bbbb cccc dddd\neeee ffff\nnext");
  });

  it("starts and ends at the selected columns", async () => {
    const t = new Terminal({ cols: 10, rows: 2 });
    await write(t, "abcdef\r\nghijkl");
    expect(selectedText(t.buffer.active, { start: { x: 2, y: 0 }, end: { x: 3, y: 1 } }, t.cols)).toBe("cdef\nghi");
  });
});
