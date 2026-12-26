import type { JSX } from "react";

import { CloseCardSessionsModal } from "./CloseCardSessionsModal";
import type { CardActions } from "../lib/use-card-actions";

interface Props {
  readonly actions: CardActions;
  readonly touch?: boolean;
  readonly onBusyChange?: (busy: boolean) => void;
  readonly onDismissed?: () => void;
  readonly onMoved?: (status: string) => void;
}

export function ClosedMoveQuestion({ actions, touch = false, onBusyChange, onDismissed, onMoved }: Props): JSX.Element | null {
  const move = actions.pendingMove;
  if (move === null) return null;
  return (
    <CloseCardSessionsModal
      taskTitle={move.taskTitle}
      columnLabel={move.columnLabel}
      sessions={move.sessions}
      onMove={async () => { await actions.confirmMove(); onMoved?.(move.status); }}
      onCloseOne={(s) => actions.closeSession(move.taskId, s.env, s.paneId, s.sessionId)}
      onDismiss={() => { actions.dismissMove(); onDismissed?.(); }}
      touch={touch}
      {...(onBusyChange === undefined ? {} : { onBusyChange })}
    />
  );
}
