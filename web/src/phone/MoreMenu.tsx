import type { JSX } from "react";

import type { Layer } from "./use-phone-nav";

interface Props {
  readonly waiting: number;
  readonly problems: number;
  readonly onOpen: (layer: Layer) => void;
}

const PILL = "h-5 min-w-5 rounded-full px-1.5 text-center text-xs leading-5";

export function MoreMenu({ waiting, problems, onOpen }: Props): JSX.Element {
  const entries = [
    { kind: "unassigned", label: "Unassigned sessions", count: waiting, tone: "bg-destructive text-destructive-foreground" },
    { kind: "health", label: "Health", count: problems, tone: "bg-warning text-warning-foreground" },
    { kind: "usage", label: "Usage", count: 0, tone: "" },
    { kind: "settings", label: "Settings", count: 0, tone: "" },
  ] as const;
  return (
    <ul className="flex-1 overflow-y-auto">
      {entries.map((e) => (
        <li key={e.kind} className="border-b border-border">
          <button type="button" onClick={() => { onOpen({ kind: e.kind }); }}
                  className="flex min-h-14 w-full items-center justify-between gap-2 px-4 text-left">
            {e.label}
            {e.count > 0 && <span className={`${PILL} ${e.tone}`}>{e.count}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}
