import type { JSX, ReactNode } from "react";

const BUTTON = "relative flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground";

/** A layer over the whole screen. */
export const SCREEN = "fixed inset-x-0 top-0 z-50 flex h-[100dvh] flex-col bg-background pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] text-foreground";

export interface MoreMarks {
  readonly waiting: boolean;
  readonly problems: boolean;
}

interface Props {
  readonly title: string;
  readonly onBack?: () => void;
  readonly onTitle?: (() => void) | undefined;
  readonly more?: MoreMarks & { readonly onOpen: () => void };
}

function moreLabel({ waiting, problems }: MoreMarks): string {
  const notes = [waiting ? "unassigned waiting" : null, problems ? "Health problems" : null].filter((n) => n !== null);
  return notes.length === 0 ? "More" : `More: ${notes.join(", ")}`;
}

export function PhoneHeader({ title, onBack, onTitle, more }: Props): JSX.Element {
  return (
    <header className="shrink-0 border-b border-border pt-[env(safe-area-inset-top)]">
      <div className="flex min-h-14 items-center gap-1 px-3">
        {onBack !== undefined && (
          <button type="button" onClick={onBack} className={BUTTON} aria-label="Back">
            <Icon><path d="M15 5l-7 7 7 7" /></Icon>
          </button>
        )}
        <h1 className="min-w-0 flex-1 truncate px-1 text-lg font-bold">
          {onTitle === undefined ? title : (
            <button type="button" onClick={onTitle} aria-haspopup="dialog"
                    className="flex min-h-11 max-w-full items-center gap-1 text-left">
              <span className="truncate">{title}</span>
              <span aria-hidden>▾</span>
            </button>
          )}
        </h1>
        {more !== undefined && (
          <button type="button" onClick={more.onOpen} className={BUTTON} aria-label={moreLabel(more)}>
            <span className="relative">
              <Icon><path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth={3} /></Icon>
              <span aria-hidden className="absolute -right-2 -top-0.5 flex gap-0.5">
                {more.waiting && <span className="h-2 w-2 rounded-full bg-destructive" />}
                {more.problems && <span className="h-2 w-2 rounded-full bg-warning" />}
              </span>
            </span>
          </button>
        )}
      </div>
    </header>
  );
}

function Icon({ children }: { readonly children: ReactNode }): JSX.Element {
  return (
    <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
         strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
  );
}

export function StreamNotice({ streamDown }: { readonly streamDown: boolean }): JSX.Element | null {
  if (!streamDown) return null;
  return (
    <p role="status" className="shrink-0 truncate bg-warning/15 px-4 py-1 text-xs text-foreground">
      Connection lost — showing old data
    </p>
  );
}
