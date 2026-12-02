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
// Tables and tool output break lines on purpose.
const FRAMED = /[─-╿⎿]/;
// A joined hard break corrupts text; a kept wrap only leaves a newline. So only rows that end
// this close to the edge count, which a long next token (code, paths) cannot satisfy alone.
const MAX_WRAP_GAP = 8;

// Claude Code wraps its own output, so a wrapped row arrives as a hard newline. A row is a
// wrap when it ends near the edge and the next row's first word would not have fit after it.
function unwrap(lines: readonly string[], startCol: number, cols: number): string[] {
  const out: string[] = [];
  let edge = 0;
  let prevRow = "";
  lines.forEach((line, i) => {
    const prev = out.at(-1);
    const body = line.replace(CONTINUATION_PREFIX, "");
    const word = /^\S+/.exec(body)?.[0] ?? "";
    const gap = cols - edge;
    const wrapped = prev !== undefined && word.length > 0 && gap >= 0 && gap <= MAX_WRAP_GAP
      && gap < word.length + 1 && QUOTED.test(prev) === QUOTED.test(line) && !LIST_ITEM.test(body)
      && !FRAMED.test(prevRow) && !FRAMED.test(line);
    if (wrapped) out[out.length - 1] = `${prev} ${body}`;
    else out.push(line);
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
