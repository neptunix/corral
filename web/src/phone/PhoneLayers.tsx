import type { DiagnosticsSnapshot } from "@shared/diagnostics-schema";
import type { JSX } from "react";

import { BoardList } from "./BoardScreen";
import { CardLayer } from "./CardLayer";
import { MoreMenu } from "./MoreMenu";
import { MoreScreens, type MoreScreen } from "./MoreScreens";
import { PhoneHeader, StreamNotice } from "./PhoneHeader";
import { RestoreLayer } from "./RestoreLayer";
import type { PhoneData } from "./use-phone-data";
import type { Layer, OpenSession, PhoneNav } from "./use-phone-nav";
import { SessionModal } from "../components/SessionModal";
import { envLabel } from "../lib/env";
import { useHoldLayout } from "../lib/layout-hold";
import { sessionLive } from "../lib/session-live";

const TITLES: Record<MoreScreen, string> = {
  unassigned: "Unassigned", health: "Health", usage: "Usage", settings: "Settings",
};

interface Props {
  readonly nav: PhoneNav;
  readonly data: PhoneData;
  readonly waiting: number;
  readonly problems: number;
  readonly diagnostics: DiagnosticsSnapshot;
  readonly onDiagnostics: (s: DiagnosticsSnapshot) => void;
  readonly board: string | null;
  readonly onPickBoard: (boardId: string) => void;
}

function SessionLayer({ session, data, onClose }: {
  readonly session: OpenSession; readonly data: PhoneData; readonly onClose: () => void;
}): JSX.Element {
  const { env, paneId, awaitAgent, title } = session;
  return (
    <SessionModal
      env={env}
      envLabel={envLabel(data.global?.envs ?? {}, env)}
      paneId={paneId}
      awaitAgent={awaitAgent}
      title={title}
      {...sessionLive(session, session.boardId === null ? [] : data.boardTasks(session.boardId).tasks, data.global)}
      canAttachFiles={data.global?.envs[env] !== undefined}
      onClose={onClose}
    />
  );
}

// A layout swap would lose the start's result.
function StartingHold(): null {
  useHoldLayout();
  return null;
}

const layerKey = (layer: Layer, depth: number): string => {
  if (layer.kind === "session") return `${layer.session.env}:${layer.session.paneId}`;
  return `${layer.kind}:${String(depth)}:${"taskId" in layer ? layer.taskId : ""}`;
};

export function PhoneLayers({
  nav, data, waiting, problems, diagnostics, onDiagnostics, board, onPickBoard,
}: Props): JSX.Element {
  return (
    <>
      {nav.layers.map((layer, depth) => {
        const key = layerKey(layer, depth);
        if (layer.kind === "session") {
          return <SessionLayer key={key} session={layer.session} data={data} onClose={nav.pop} />;
        }
        if (layer.kind === "card") {
          return <CardLayer key={key} boardId={layer.boardId} taskId={layer.taskId} data={data} nav={nav} />;
        }
        if (layer.kind === "starting") return <StartingHold key={key} />;
        if (layer.kind === "restore") return <RestoreLayer key={key} layer={layer} data={data} nav={nav} />;
        const title = layer.kind === "more" ? "More" : layer.kind === "boards" ? "Boards" : TITLES[layer.kind];
        return (
          <section key={key}
                   className="fixed inset-x-0 top-0 z-50 flex h-[100dvh] flex-col bg-background pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] text-foreground">
            <PhoneHeader title={title} onBack={nav.pop} />
            <StreamNotice streamDown={data.streamDown} />
            {layer.kind === "more" ? <MoreMenu waiting={waiting} problems={problems} onOpen={nav.push} />
              : layer.kind === "boards" ? <BoardList boards={data.boards} waiting={data.waitingByBoard} current={board}
                                                     onPick={(id) => { onPickBoard(id); nav.pop(); }} />
                : <MoreScreens kind={layer.kind} data={data} diagnostics={diagnostics} onDiagnostics={onDiagnostics}
                               onPush={nav.push} onBack={nav.pop} />}
          </section>
        );
      })}
    </>
  );
}
