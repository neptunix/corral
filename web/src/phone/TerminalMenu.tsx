import { useState, type JSX } from "react";

import { CloseSessionModal } from "../components/CloseSessionModal";
import { TOUCH_TARGETS } from "../lib/touch-targets";

const ITEM = "block min-h-12 w-full px-4 text-left text-base";
// The dialog is taller than a phone turned sideways.
const DIALOG = `${TOUCH_TARGETS} [&>[role=dialog]]:items-start [&>[role=dialog]]:overflow-y-auto [&>[role=dialog]>div]:my-auto`;

type CloseProps = Omit<Parameters<typeof CloseSessionModal>[0], "onDismiss">;

/** The ⋯ menu of a card's session, and the confirmation its Close asks. */
export function TerminalMenu({ open, offsetTop, onDismiss, onOpenCard, session }: {
  readonly open: boolean;
  /** How far the header has moved down. */
  readonly offsetTop: number;
  readonly onDismiss: () => void;
  readonly onOpenCard: () => void;
  readonly session: CloseProps;
}): JSX.Element {
  const [closing, setClosing] = useState(false);
  return (
    <>
      {open && (
        <>
          <div aria-hidden className="fixed inset-0 z-20" onClick={onDismiss} />
          <div style={{ marginTop: offsetTop }} className="absolute right-2 top-[calc(env(safe-area-inset-top)+3.25rem)] z-30 w-48 overflow-hidden rounded-lg border border-border bg-card shadow-2xl">
            <button type="button" className={ITEM} onClick={() => { onDismiss(); onOpenCard(); }}>Open card</button>
            <button type="button" className={`${ITEM} border-t border-border text-destructive`}
                    onClick={() => { onDismiss(); setClosing(true); }}>Close session</button>
          </div>
        </>
      )}
      {closing && (
        <div className={DIALOG}>
          <CloseSessionModal {...session} onDismiss={() => { setClosing(false); }} />
        </div>
      )}
    </>
  );
}
