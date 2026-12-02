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

// TUIs pad rows with real spaces to the pane width, so xterm copies them as content.
export function cleanSelection(text: string, startCol: number): string {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd());
  const isCounted = (l: string, i: number): boolean => l.length > 0 && !(startCol > 0 && i === 0);
  const counted = lines.filter(isCounted);
  const shared = counted.length > 0 ? Math.min(...counted.map(indentOf)) : 0;
  const dedented = lines.map((l, i) => stripIndent(l, i === 0 ? Math.max(0, shared - startCol) : shared));
  return stripQuoteBar(dedented, isCounted).join("\n");
}
