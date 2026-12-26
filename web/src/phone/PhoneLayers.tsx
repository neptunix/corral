import type { EnrichedTask } from "@shared/board-schema";
import type { DiagnosticsSnapshot } from "@shared/diagnostics-schema";
import type { JSX } from "react";

import { MoreMenu } from "./MoreMenu";
import { MoreScreens, type MoreScreen } from "./MoreScreens";
import { PhoneHeader, StreamNotice } from "./PhoneHeader";
import { CardScreen } from "./screens";
import type { PhoneData } from "./use-phone-data";
import type { Layer, OpenSession, PhoneNav } from "./use-phone-nav";
import { SessionModal } from "../components/SessionModal";
import { envLabel } from "../lib/env";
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
}

/** Board tasks first; the Recent copy covers the gap before the board's first frame. */
function knownTasks(data: PhoneData): readonly EnrichedTask[] {
  return [...(data.boardState?.tasks ?? []), ...(data.recent ?? []).map((c) => c.task)];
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
      {...sessionLive(env, paneId, knownTasks(data), data.global)}
      canAttachFiles={data.global?.envs[env] !== undefined}
      onClose={onClose}
    />
  );
}

const layerKey = (layer: Layer, depth: number): string =>
  layer.kind === "session" ? `${layer.session.env}:${layer.session.paneId}` : `${layer.kind}:${String(depth)}`;

export function PhoneLayers({ nav, data, waiting, problems, diagnostics, onDiagnostics }: Props): JSX.Element {
  return (
    <>
      {nav.layers.map((layer, depth) => {
        if (layer.kind === "session") {
          return <SessionLayer key={layerKey(layer, depth)} session={layer.session} data={data} onClose={nav.pop} />;
        }
        const task = layer.kind === "card"
          ? knownTasks(data).find((t) => t.id === layer.taskId)
          : undefined;
        const title = layer.kind === "card" ? task?.title ?? "Card" : layer.kind === "more" ? "More" : TITLES[layer.kind];
        return (
          <section key={layerKey(layer, depth)}
                   className="fixed inset-x-0 top-0 z-40 flex h-[100dvh] flex-col bg-background px-[env(safe-area-inset-left)] pb-[env(safe-area-inset-bottom)] text-foreground">
            <PhoneHeader title={title} onBack={nav.pop} />
            <StreamNotice streamDown={data.streamDown} />
            {layer.kind === "card" ? <CardScreen task={task} />
              : layer.kind === "more" ? <MoreMenu waiting={waiting} problems={problems} onOpen={nav.push} />
                : <MoreScreens kind={layer.kind} data={data} diagnostics={diagnostics} onDiagnostics={onDiagnostics}
                               onPush={nav.push} onBack={nav.pop} />}
          </section>
        );
      })}
    </>
  );
}
