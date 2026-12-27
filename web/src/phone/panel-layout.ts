import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from "react";

import type { Viewport } from "../lib/visual-viewport";

export const PANEL_GAP = 8;

/** All in px from the top of the screen layer, which the keyboard does not resize. */
interface Measurements {
  readonly rootHeight: number;
  readonly boxTop: number;
  readonly boxHeight: number;
  readonly viewport: Viewport | null;
  /** Bottom of the terminal's last line, from the top of its box. */
  readonly contentBottom: number;
  /** Null when folded. */
  readonly panel: { readonly top: number; readonly height: number } | null;
  /** How far the panel is dragged up. */
  readonly lift: number;
}

export interface PanelLayout {
  /** What the keyboard hides at the bottom. */
  readonly covered: number;
  /** How far the terminal slides up. */
  readonly shift: number;
  readonly maxLift: number;
}

export function panelLayout({ rootHeight, boxTop, boxHeight, viewport, contentBottom, panel, lift }: Measurements): PanelLayout {
  const bottom = viewport === null ? rootHeight : Math.min(rootHeight, viewport.offsetTop + viewport.height);
  const covered = rootHeight - bottom;
  const visible = panel !== null && lift === 0 ? panel.top : bottom;
  const hidden = Math.max(0, boxTop + boxHeight - visible);
  // Just enough for the last line to clear what covers it.
  const overlap = Math.max(0, boxTop + contentBottom - visible);
  const shift = panel === null && covered === 0 ? 0 : Math.min(overlap, hidden);
  // The header follows the scrolled viewport down over the box.
  const top = boxTop + (viewport?.offsetTop ?? 0);
  const maxLift = panel === null ? 0 : Math.max(0, bottom - top - panel.height - 2 * PANEL_GAP);
  return { covered, shift, maxLift };
}

interface Args {
  readonly rootRef: RefObject<HTMLElement | null>;
  readonly boxRef: RefObject<HTMLElement | null>;
  readonly panelRef: RefObject<HTMLElement | null>;
  readonly viewport: Viewport | null;
  readonly lift: number;
  readonly contentBottomPx: () => number;
  readonly onRender: (cb: () => void) => () => void;
}

const FLAT: PanelLayout = { covered: 0, shift: 0, maxLift: 0 };

/** Measured again on every render, terminal output and panel resize. */
export function usePanelLayout({ rootRef, boxRef, panelRef, viewport, lift, contentBottomPx, onRender }: Args): PanelLayout {
  const [layout, setLayout] = useState(FLAT);

  const measure = useCallback(() => {
    const root = rootRef.current;
    const box = boxRef.current;
    if (root === null || box === null) return;
    const panel = panelRef.current;
    const next = panelLayout({
      rootHeight: root.clientHeight, boxTop: box.offsetTop, boxHeight: box.offsetHeight, viewport, lift,
      contentBottom: contentBottomPx(),
      panel: panel === null ? null : { top: panel.offsetTop, height: panel.offsetHeight },
    });
    setLayout((prev) => (
      prev.covered === next.covered && prev.shift === next.shift && prev.maxLift === next.maxLift ? prev : next
    ));
  }, [rootRef, boxRef, panelRef, viewport, lift, contentBottomPx]);

  useLayoutEffect(() => { measure(); });
  useEffect(() => onRender(measure), [onRender, measure]);
  const panel = panelRef.current;
  useEffect(() => {
    if (panel === null) return;
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => { observer.disconnect(); };
  }, [panel, measure]);

  return layout;
}
