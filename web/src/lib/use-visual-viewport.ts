import { useEffect, useState } from "react";

import { observeViewport, readViewport, type Viewport } from "./visual-viewport";

/** The region a soft keyboard leaves visible; null when off or unsupported. */
export function useVisualViewport(enabled: boolean): Viewport | null {
  const [viewport, setViewport] = useState<Viewport | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const sync = (): void => { setViewport(readViewport(window)); };
    sync();
    return observeViewport(window, sync);
  }, [enabled]);
  return enabled ? viewport : null;
}
