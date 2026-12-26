import type { GatewayStatus } from "@shared/gateway-schema";
import { useCallback, useEffect, useRef, useState } from "react";

import { api, ApiError, type GatewayChange } from "./api";

const OPEN_POLL_MS = 3000;
const CLOSED_POLL_MS = 30_000;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The blocking request in flight. */
export type GatewayPending = "on" | "off" | "other" | null;

export interface Gateway {
  /** False once the server says it has no gateway. */
  readonly available: boolean;
  readonly status: GatewayStatus | null;
  readonly pending: GatewayPending;
  readonly error: string | null;
  readonly configure: (change: GatewayChange) => void;
  readonly end: (sessionId: string) => void;
}

export function useGateway(open: boolean): Gateway {
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [available, setAvailable] = useState(true);
  const [pending, setPending] = useState<GatewayPending>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Bumped around every action, so a poll sent earlier cannot undo its result.
  const generation = useRef(0);

  const refresh = useCallback((): void => {
    const sent = generation.current;
    api.gateway.get()
      .then((next) => {
        if (sent !== generation.current) return;
        setStatus(next);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.code === "unavailable") setAvailable(false);
        else setLoadError(messageOf(err));
      });
  }, []);

  useEffect(refresh, [refresh]);
  useEffect(() => {
    if (!open) return;
    setActionError(null);
    refresh();
  }, [open, refresh]);

  const closedPoll = status?.enabled === true ? CLOSED_POLL_MS : null;
  const pollMs = open ? OPEN_POLL_MS : closedPoll;
  useEffect(() => {
    if (pollMs === null) return;
    const timer = setInterval(refresh, pollMs);
    return () => { clearInterval(timer); };
  }, [pollMs, refresh]);

  const run = (action: () => Promise<GatewayStatus>, as: GatewayPending): void => {
    generation.current += 1;
    if (as !== null) setPending(as);
    setActionError(null);
    action()
      .then((next) => {
        generation.current += 1;
        setStatus(next);
      })
      .catch((err: unknown) => { setActionError(messageOf(err)); })
      .finally(() => { if (as !== null) setPending(null); });
  };

  return {
    available, status, pending,
    error: actionError ?? loadError,
    configure: (change) => {
      // A name-only save must not disable controls: the tap that blurred the field would be lost.
      let as: GatewayPending = change.env === undefined ? null : "other";
      if (change.enabled !== undefined) as = change.enabled ? "on" : "off";
      run(() => api.gateway.configure(change), as);
    },
    end: (sessionId) => { run(() => api.gateway.end(sessionId), "other"); },
  };
}
