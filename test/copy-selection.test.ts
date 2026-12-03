import { describe, expect, it } from "vitest";

import { cleanSelection } from "../web/src/lib/copy-selection";

describe("cleanSelection", () => {
  it("strips trailing padding on every line", () => {
    expect(cleanSelection("a   \nb\t \n", 0)).toBe("a\nb\n");
  });

  it("removes the indent every non-blank line shares, keeping relative indent", () => {
    const text = "  What v8 has   \n  - one, wrapped\n    continuation  \n      \n  - two";
    expect(cleanSelection(text, 0)).toBe("What v8 has\n- one, wrapped\n  continuation\n\n- two");
  });

  it("keeps indentation when some line starts at column 0", () => {
    expect(cleanSelection("def f():\n    return 1", 0)).toBe("def f():\n    return 1");
  });

  it("treats Claude's gutter marker as indent", () => {
    expect(cleanSelection("● Yes, small.\n\n  Why: padding.", 0)).toBe("Yes, small.\n\nWhy: padding.");
    expect(cleanSelection("❯ yes, do it\n  as a PR", 0)).toBe("yes, do it\nas a PR");
  });

  it("keeps a marker that is content, not gutter", () => {
    expect(cleanSelection("● a\nb", 0)).toBe("● a\nb");
  });

  it("leaves a first line that starts mid-row out of the shared indent", () => {
    expect(cleanSelection("possible.\n  Why: padding.\n    nested", 10)).toBe("possible.\nWhy: padding.\n  nested");
  });

  it("strips only the gutter left on a first line that starts inside it", () => {
    expect(cleanSelection(" Yes\n  Why", 1)).toBe("Yes\nWhy");
  });

  it("strips the quote bar when every non-blank line carries it", () => {
    const text = "  ▎ First paragraph.   \n  ▎\n  ▎ Second, with\n  ▎   an indented line\n";
    expect(cleanSelection(text, 0)).toBe("First paragraph.\n\nSecond, with\n  an indented line\n");
  });

  it("keeps the quote bar when a line lacks it", () => {
    expect(cleanSelection("▎ quoted\nplain", 0)).toBe("▎ quoted\nplain");
  });

  it("keeps a bar that is not followed by a space", () => {
    expect(cleanSelection("▎x\n▎y", 0)).toBe("▎x\n▎y");
  });

  it("strips the quote bar under a first line that starts mid-row", () => {
    expect(cleanSelection("tail of a line\n  ▎ next\n  ▎ last", 10)).toBe("tail of a line\nnext\nlast");
    expect(cleanSelection("▎ from the bar\n  ▎ next", 2)).toBe("from the bar\nnext");
  });

  it("normalises CRLF", () => {
    expect(cleanSelection("  a  \r\n  b", 0)).toBe("a\nb");
  });
});

describe("cleanSelection rejoins rows Claude Code wrapped", () => {
  const cols = 20;

  it("joins a row whose next word would not have fit", () => {
    expect(cleanSelection("  aaaa bbbb cccc\n  dddd eeee", 0, cols)).toBe("aaaa bbbb cccc dddd eeee");
  });

  it("keeps a break when the next word would have fit", () => {
    expect(cleanSelection("  aaaa bbbb\n  cccc", 0, cols)).toBe("aaaa bbbb\ncccc");
  });

  it("joins wrapped quote rows and drops the bar of the continuation", () => {
    expect(cleanSelection("  ▎ aaaa bbbb cccc\n  ▎ dddd", 0, cols)).toBe("aaaa bbbb cccc dddd");
  });

  it("joins a list item's continuation but not the next item", () => {
    expect(cleanSelection("  - aaaa bbbb cccc\n    dddd\n  - eeee ffff gggg\n  - hhhh", 0, cols))
      .toBe("- aaaa bbbb cccc dddd\n- eeee ffff gggg\n- hhhh");
  });

  it("does not join across a quote boundary", () => {
    expect(cleanSelection("  aaaa bbbb cccc\n  ▎ dddd", 0, cols)).toBe("aaaa bbbb cccc\n▎ dddd");
  });

  it("rejoins a paragraph wrapped at a real pane width", () => {
    const first = "Paragraph one. The quick brown fox jumps over the lazy dog while the careful reviewer reads every line of the long paragraph twice, checking that nothing was lost between the rows of the";
    const second = "terminal and that each word arrives once.";
    expect(cleanSelection(`  ${first}\n  ${second}\n\n  Short line.`, 0, 190)).toBe(`${first} ${second}\n\nShort line.`);
  });

  it("rejoins a paragraph wrapped over three rows", () => {
    expect(cleanSelection("  aaaa bbbb cccc\n  dddd eeee ffff\n  gggg", 0, cols)).toBe("aaaa bbbb cccc dddd eeee ffff gggg");
  });

  it("keeps a hard break before a long token when the row ends far from the edge", () => {
    const code = "  const x = someFunction(argumentNumberOne, argumentNumberTwo);\n  someOtherCall();";
    expect(cleanSelection(code, 0, 75)).toBe("const x = someFunction(argumentNumberOne, argumentNumberTwo);\nsomeOtherCall();");
  });

  it("keeps a row longer than the pane, which xterm already joined", () => {
    expect(cleanSelection("  aaaa bbbb cccc dddd eeee\n  ffff", 0, cols)).toBe("aaaa bbbb cccc dddd eeee\nffff");
  });

  it("keeps table and tool-output rows apart", () => {
    expect(cleanSelection("  │ aaaa │ bbbb cc │\n  ├──────┼─────────┤", 0, cols)).toBe("│ aaaa │ bbbb cc │\n├──────┼─────────┤");
    expect(cleanSelection("  ⎿ aaaa bbbb cccc\n    dddd", 0, cols)).toBe("⎿ aaaa bbbb cccc\n  dddd");
  });

  it("joins a list item's wrap past the gap cap, but not its hard break", () => {
    const rows = "  1. aaaa bbbb cc\n     longwordhereandmore dd\n     ee";
    expect(cleanSelection(rows, 0, 30)).toBe("1. aaaa bbbb cc longwordhereandmore dd\n   ee");
  });

  it("keeps the list item's hang across a hard break inside it", () => {
    const rows = "  1. aaaa bbbb cc dd\n     ee ffff gggg hh\n     longwordhere";
    expect(cleanSelection(rows, 0, 30)).toBe("1. aaaa bbbb cc dd\n   ee ffff gggg hh longwordhere");
  });

  it("drops the hang once a row leaves the list item", () => {
    const rows = "  1. aaaa\n  para text here\n     longwordhereandmore";
    expect(cleanSelection(rows, 0, 30)).toBe("1. aaaa\npara text here\n   longwordhereandmore");
  });

  it("keeps the gap cap for rows that are not hung under a list item", () => {
    expect(cleanSelection("  aaaa bbbb cc\n  longwordhereandmore", 0, 30)).toBe("aaaa bbbb cc\nlongwordhereandmore");
  });

  it("measures a first row that starts mid-row from its start column", () => {
    expect(cleanSelection("bbbb cccc\n  dddd", 7, cols)).toBe("bbbb cccc dddd");
  });
});
