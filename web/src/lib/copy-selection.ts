import type { IBuffer, IBufferRange } from "@xterm/xterm";

// xterm's own copy joins a row to the next one marked wrapped. A resize reflows rows and sets that
// mark; an app repainting the row without clearing it from column 0 leaves it stale, and the copy
// then glues in rows and leftovers of the old width. A real autowrap fills the row to the last
// column, so only then is the mark trusted. The last cell is empty after a wide char too: as its
// second half (width 0), or when the char did not fit and opens the next row.
export function selectedText(buffer: IBuffer, range: IBufferRange, cols: number): string {
  let text = "";
  for (let y = range.start.y; y <= range.end.y; y++) {
    const line = buffer.getLine(y);
    if (line === undefined) continue;
    const last = y === range.end.y;
    const next = buffer.getLine(y + 1);
    const end = line.getCell(cols - 1);
    const blankEnd = end?.getChars() === "" && end.getWidth() === 1;
    const filled = end !== undefined && (!blankEnd || next?.getCell(0)?.getWidth() === 2);
    const joined = !last && next?.isWrapped === true && filled;
    text += line.translateToString(!joined || blankEnd,y === range.start.y ? range.start.x : 0, last ? range.end.x : cols);
    if (!last && !joined) text += "\n";
  }
  return text;
}

// Claude Code's message markers sit in the 2-col gutter it indents every line by.
const GUTTER_MARKER = /^[●⏺❯](?= )/;

function asIndent(line: string): string {
  return line.replace(GUTTER_MARKER, " ");
}

function indentOf(line: string): number {
  return asIndent(line).search(/[^ ]|$/);
}

// The n > 0 guard keeps a column-0 marker that is content, not gutter.
function stripIndent(line: string, n: number): string {
  return n > 0 ? asIndent(line).slice(Math.min(n, indentOf(line))) : line;
}

// Claude Code draws a quote block with this bar before every line.
const QUOTE_BAR = /^▎(?: |$)/;

// Only when every counted line carries it, so a bar that is content survives.
function stripQuoteBar(lines: readonly string[], isCounted: (l: string, i: number) => boolean): string[] {
  const counted = lines.filter(isCounted);
  if (counted.length === 0 || !counted.every((l) => QUOTE_BAR.test(l))) return [...lines];
  return lines.map((l) => l.replace(QUOTE_BAR, ""));
}

const QUOTED = /^[●⏺❯ ]*▎(?: |$)/;
const CONTINUATION_PREFIX = /^ *(?:▎ ?)?/;
const LIST_ITEM = /^(?:[-*+•]|\d+[.)]) /;
const LIST_MARKER = /^[●⏺❯ ]*(?:[-*+•]|\d+[.)]) /;
// Tables and tool output break lines on purpose.
const FRAMED = /[─-╿⎿]/;
// A joined hard break corrupts text; a kept wrap only leaves a newline. So only rows that end
// this close to the edge count, which a long next token (code, paths) cannot satisfy alone.
// A row hung under a list item's text is prose, so the cap does not apply to it.
const MAX_WRAP_GAP = 8;

// Claude Code wraps its own output, so a wrapped row arrives as a hard newline. A row is a
// wrap when it ends near the edge and the next row's first word would not have fit after it.
function unwrap(lines: readonly string[], startCol: number, cols: number): string[] {
  const out: string[] = [];
  let edge = 0;
  let prevRow = "";
  let hang = -1;
  lines.forEach((line, i) => {
    const prev = out.at(-1);
    const body = line.replace(CONTINUATION_PREFIX, "");
    const word = /^\S+/.exec(body)?.[0] ?? "";
    const gap = cols - edge;
    const indent = line.search(/\S/);
    const wrapped = prev !== undefined && word.length > 0 && gap >= 0 && (gap <= MAX_WRAP_GAP || indent === hang)
      && gap < word.length + 1 && QUOTED.test(prev) === QUOTED.test(line) && !LIST_ITEM.test(body)
      && !FRAMED.test(prevRow) && !FRAMED.test(line);
    if (wrapped) out[out.length - 1] = `${prev} ${body}`;
    else {
      out.push(line);
      hang = LIST_MARKER.exec(line)?.[0].length ?? (indent === hang ? hang : -1);
    }
    edge = (i === 0 ? startCol : 0) + line.length;
    prevRow = line;
  });
  return out;
}

// TUIs pad rows with real spaces to the pane width, so xterm copies them as content.
export function cleanSelection(text: string, startCol: number, cols = Infinity): string {
  const lines = unwrap(text.split(/\r?\n/).map((l) => l.trimEnd()), startCol, cols);
  const isCounted = (l: string, i: number): boolean => l.length > 0 && !(startCol > 0 && i === 0);
  const counted = lines.filter(isCounted);
  const shared = counted.length > 0 ? Math.min(...counted.map(indentOf)) : 0;
  const dedented = lines.map((l, i) => stripIndent(l, i === 0 ? Math.max(0, shared - startCol) : shared));
  return stripQuoteBar(dedented, isCounted).join("\n");
}
