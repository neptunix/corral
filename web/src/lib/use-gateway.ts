import type { GatewayStatus } from "@shared/gateway-schema";
import { useCallback, useEffect, useRef, useState } from "react";

import { api, ApiError, type GatewayChange } from "./api";

const POLL_MS = 3000;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export interface Gateway {
  /** False once the server says it has no gateway. */
  readonly available: boolean;
  readonly status: GatewayStatus | null;
  readonly pending: boolean;
  readonly error: string | null;
  readonly configure: (change: GatewayChange) => void;
  readonly end: (sessionId: string) => void;
}

export function useGateway(open: boolean): Gateway {
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [available, setAvailable] = useState(true);
  const [pending, setPending] = useState(false);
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
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => { clearInterval(timer); };
  }, [open, refresh]);

  const run = (action: () => Promise<GatewayStatus>): void => {
    generation.current += 1;
    setPending(true);
    setActionError(null);
    action()
      .then((next) => {
        generation.current += 1;
        setStatus(next);
      })
      .catch((err: unknown) => { setActionError(messageOf(err)); })
      .finally(() => { setPending(false); });
  };

  return {
    available, status, pending,
    error: actionError ?? loadError,
    configure: (change) => { run(() => api.gateway.configure(change)); },
    end: (sessionId) => { run(() => api.gateway.end(sessionId)); },
  };
}
