/** How far the terminal slides up so its last line clears what covers it. */
export function terminalShift(contentBottom: number, visibleBottom: number): number {
  return Math.max(0, contentBottom - visibleBottom);
}
