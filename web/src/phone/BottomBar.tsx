import type { JSX } from "react";

import type { PhoneScreen } from "./use-phone-nav";

const ENTRIES: readonly { readonly screen: PhoneScreen; readonly label: string; readonly path: string }[] = [
  { screen: "recent", label: "Recent", path: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5h4" },
  { screen: "board", label: "Board", path: "M4 4h16v16H4zM9.5 4v16M14.5 4v16" },
  { screen: "new", label: "New", path: "M12 5v14M5 12h14" },
];

interface Props {
  readonly screen: PhoneScreen;
  readonly waiting: number;
  readonly onSelect: (screen: PhoneScreen) => void;
}

export function BottomBar({ screen, waiting, onSelect }: Props): JSX.Element {
  return (
    <nav aria-label="Sections" className="flex shrink-0 border-t border-border bg-card pb-[env(safe-area-inset-bottom)]">
      {ENTRIES.map((e) => (
        <button key={e.screen} type="button" onClick={() => { onSelect(e.screen); }}
                aria-current={screen === e.screen ? "page" : undefined}
                className="relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs text-muted-foreground aria-[current=page]:text-primary">
          <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
               strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={e.path} /></svg>
          {e.label}
          {e.screen === "recent" && waiting > 0 && (
            <span aria-label={`${String(waiting)} waiting`}
                  className="absolute left-1/2 top-1 ml-2 h-4 min-w-4 rounded-full bg-destructive px-1 text-center text-[10px] leading-4 text-destructive-foreground">
              {waiting}
            </span>
          )}
        </button>
      ))}
    </nav>
  );
}
