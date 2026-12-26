import type { DiagnosticsSnapshot } from "@shared/diagnostics-schema";
import type { SessionRow } from "@shared/schema";
import type { JSX } from "react";

import type { PhoneData } from "./use-phone-data";
import type { Layer } from "./use-phone-nav";
import { HealthPanel } from "../components/HealthPanel";
import { SettingsModal } from "../components/SettingsModal";
import { ThemeSwitch } from "../components/ThemeSwitch";
import { UnassignedView } from "../components/UnassignedView";
import { UsageFooter } from "../components/UsageFooter";
import { api } from "../lib/api";
import { envLabel } from "../lib/env";

export type MoreScreen = "unassigned" | "health" | "usage" | "settings";

interface Props {
  readonly kind: MoreScreen;
  readonly data: PhoneData;
  readonly diagnostics: DiagnosticsSnapshot;
  readonly onDiagnostics: (s: DiagnosticsSnapshot) => void;
  readonly onPush: (layer: Layer) => void;
  readonly onBack: () => void;
}

async function orAlert(what: string, action: () => Promise<unknown>, done: () => void): Promise<void> {
  try {
    await action();
  } catch (err) {
    window.alert(`${what} failed: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  done();
}

const fromSession = (title: string, s: SessionRow, name: string | null) => ({
  title, env: s.env, paneId: s.paneId, name: name ?? "",
  tabLabel: s.tab !== "?" ? s.tab : "",
  workspaceLabel: s.workspace !== "?" ? s.workspace : "",
});

export function MoreScreens({ kind, data, diagnostics, onDiagnostics, onPush, onBack }: Props): JSX.Element {
  const { global, boards, refresh } = data;
  switch (kind) {
    case "unassigned":
      if (global === null) return <p className="p-4 text-muted-foreground">Loading…</p>;
      return (
        // The reused dialogs have 14px fields (iOS zooms into those) and a fixed 384px width.
        <div className="flex min-h-0 min-w-0 flex-1 flex-col [&>div>h2]:hidden [&>div]:p-3 [&_.w-96]:max-w-[calc(100vw-1rem)] [&_button]:min-h-11 [&_input]:min-h-11 [&_input]:text-base [&_select]:min-h-11 [&_select]:text-base">
          <UnassignedView
            sessions={global.unassigned}
            boards={boards}
            envs={global.envs}
            onOpen={(env, paneId, awaitAgent = false, title = "") => {
              const sessionId = global.unassigned.find((s) => s.env === env && s.paneId === paneId)?.sessionId ?? null;
              onPush({ kind: "session", session: { env, paneId, sessionId, boardId: null, taskId: null, title, awaitAgent } });
            }}
            onCreateTask={(bid, title, session, name) => {
              void orAlert("Create task", () => api.tasks.fromSession(bid, fromSession(title, session, name)), refresh);
            }}
            onAssignTask={(bid, tid, session) => {
              void orAlert("Assign", () => api.tasks.attach(bid, tid, session.env, session.paneId), refresh);
            }}
          />
        </div>
      );
    case "health":
      return (
        // Its title and collapse glyph duplicate the header.
        <div className="flex min-h-0 flex-1 flex-col [&_[data-title]]:hidden [&_[title=Collapse]]:hidden [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_button]:min-h-11 [&_button]:min-w-11">
          <HealthPanel
            className="min-h-0 w-full flex-1"
            snapshot={diagnostics}
            streamDown={data.streamDown}
            labelFor={(id) => envLabel(global?.envs ?? {}, id)}
            onClose={onBack}
            onSnapshot={onDiagnostics}
          />
        </div>
      );
    case "usage": {
      const accounts = global?.accounts ?? [];
      if (accounts.length === 0) return <p className="p-4 text-muted-foreground">No usage data yet.</p>;
      return <div className="flex-1 overflow-y-auto [&_footer>div]:flex-wrap"><UsageFooter accounts={accounts} /></div>;
    }
    case "settings":
      return (
        <div className="flex-1 overflow-y-auto [&_button]:flex [&_button]:min-h-11 [&_button]:min-w-11 [&_button]:items-center [&_button]:justify-center">
          <div className="flex flex-col items-start gap-2 px-6 pt-4">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Theme</span>
            <ThemeSwitch />
          </div>
          <SettingsModal />
        </div>
      );
  }
}
