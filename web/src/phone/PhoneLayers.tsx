import type { DiagnosticsSnapshot } from "@shared/diagnostics-schema";
import type { JSX } from "react";

import { BoardList } from "./BoardScreen";
import { CardLayer } from "./CardLayer";
import { MoreMenu } from "./MoreMenu";
import { MoreScreens, type MoreScreen } from "./MoreScreens";
import { PhoneHeader, SCREEN, StreamNotice } from "./PhoneHeader";
import { PhoneTerminal } from "./PhoneTerminal";
import { RestoreLayer } from "./RestoreLayer";
import type { PhoneData } from "./use-phone-data";
import type { Layer, PhoneNav } from "./use-phone-nav";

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

const layerIds = new WeakMap<Layer, number>();
let lastLayerId = 0;

// Not by depth: a layer below can close, and a remount would drop what was typed.
function layerKey(layer: Layer): string {
  if (layer.kind === "session") return `${layer.session.env}:${layer.session.paneId}`;
  const id = layerIds.get(layer) ?? ++lastLayerId;
  layerIds.set(layer, id);
  return `${layer.kind}:${String(id)}`;
}

export function PhoneLayers({
  nav, data, waiting, problems, diagnostics, onDiagnostics, board, onPickBoard,
}: Props): JSX.Element {
  return (
    <>
      {nav.layers.map((layer) => {
        const key = layerKey(layer);
        if (layer.kind === "session") {
          return <PhoneTerminal key={key} layer={layer} data={data} nav={nav} />;
        }
        if (layer.kind === "card") {
          return <CardLayer key={key} layer={layer} data={data} nav={nav} />;
        }
        if (layer.kind === "starting") return null;
        if (layer.kind === "restore") return <RestoreLayer key={key} layer={layer} data={data} nav={nav} />;
        const title = layer.kind === "more" ? "More" : layer.kind === "boards" ? "Boards" : TITLES[layer.kind];
        return (
          <section key={key} className={SCREEN}>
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
