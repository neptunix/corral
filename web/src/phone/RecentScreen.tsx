import type { JSX } from "react";

import { PhoneCard } from "./PhoneCard";
import type { PhoneData } from "./use-phone-data";
import type { Layer } from "./use-phone-nav";

interface Props {
  readonly data: PhoneData;
  readonly onPush: (layer: Layer) => void;
  readonly onNew: () => void;
}

export function RecentScreen({ data, onPush, onNew }: Props): JSX.Element {
  if (data.recent === null) return <p className="p-4 text-muted-foreground">Loading…</p>;
  if (data.recent.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 p-4">
        <p className="text-muted-foreground">No sessions yet</p>
        <button type="button" onClick={onNew}
                className="min-h-11 rounded bg-primary px-4 text-primary-foreground">New session</button>
      </div>
    );
  }
  return (
    <ul className="flex flex-col gap-3 p-3">
      {data.recent.map(({ boardId, boardLabel, task, activityAtMs }) => (
        <PhoneCard key={`${boardId}/${task.id}`} boardId={boardId} task={task} meta={boardLabel}
                   atMs={activityAtMs} envs={data.global?.envs ?? {}} onPush={onPush} />
      ))}
    </ul>
  );
}
