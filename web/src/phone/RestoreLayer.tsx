import { useEffect, useRef, useState, type JSX } from "react";

import type { PhoneData } from "./use-phone-data";
import type { Layer, OpenSession, PhoneNav } from "./use-phone-nav";
import { RestoreSessionModal } from "../components/RestoreSessionModal";
import { api } from "../lib/api";
import { useHoldLayout } from "../lib/layout-hold";

interface Props {
  readonly layer: Extract<Layer, { readonly kind: "restore" }>;
  readonly data: PhoneData;
  readonly nav: PhoneNav;
}

export function RestoreLayer({ layer, data, nav }: Props): JSX.Element {
  useHoldLayout();
  const { env, paneId, sessionId, boardId, taskId, title } = layer;
  const resumable = sessionId !== null && sessionId !== "";
  const [lastActive, setLastActive] = useState<number | null>(null);
  const restored = useRef<OpenSession | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    if (sessionId === null || sessionId === "") return;
    let cancelled = false;
    api.sessions.lastActive(env, sessionId)
      .then((r) => { if (!cancelled) setLastActive(r.lastActive); })
      .catch(() => { if (!cancelled) setLastActive(null); });
    return () => { cancelled = true; };
  }, [env, sessionId]);

  const { setGuard, pop, push } = nav;
  useEffect(() => {
    setGuard(() => !busy.current);
    return () => { setGuard(null); };
  }, [setGuard]);

  async function restore(): Promise<void> {
    busy.current = true;
    try {
      const link = await api.tasks.resume(boardId, taskId, env, paneId, sessionId);
      restored.current = {
        env: link.env, paneId: link.paneId, sessionId: link.sessionId, boardId, taskId, title, awaitAgent: true,
      };
      data.refresh();
    } finally {
      busy.current = false;
    }
  }

  // The dialog closes itself on success, so the terminal replaces it here.
  function close(): void {
    setGuard(null);
    pop();
    if (restored.current !== null) push({ kind: "session", session: restored.current });
  }

  return (
    <RestoreSessionModal touch name={layer.name} sessionId={sessionId} lastActive={lastActive}
                         resumable={resumable} onRestore={restore} onClose={close} />
  );
}
