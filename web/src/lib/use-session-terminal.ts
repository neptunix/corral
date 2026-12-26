import { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import {
  ATTACH_LIVE_AFTER_MS, ATTACH_RETRY_DELAY_MS, jitter, RECONNECT_BASE_MS, RECONNECT_COLD_ATTEMPTS,
  RECONNECT_LIMIT_DELAY_MS, RECONNECT_MAX_MS, reconnectNominalMs, RECONNECT_STABLE_MS,
  RESUME_PROBE_MS, type ResumeTrigger, resumeAction, shouldReconnectAfterClose, shouldRetryAttach,
} from "./attach";
import { attachForcedSelectionGuard } from "./forced-selection";
import { closeMessage } from "./protocol";
import { createResizeGate } from "./resize-gate";
import { attachTerminalInput } from "./terminal-input";
import { readTerminalPrefs } from "./terminal-prefs";
import { attachCopyOnSelect, attachFrameSizing, attachTapFocusGuard, contentBottom, createTerminal, TERM_THEME } from "./terminal-setup";
import { attachTouchScroll } from "./touch-scroll";
import { attachWheelGain } from "./wheel-gain";
import { useTheme } from "../components/ThemeProvider";

import "@xterm/xterm/css/xterm.css";

export type TerminalPhase = "starting" | "live" | "checking" | "reconnecting" | "closed";

interface Args {
  readonly env: string;
  readonly paneId: string;
  readonly awaitAgent: boolean;
  readonly focusOnOpen: boolean;
  readonly focusOnTap: boolean;
  readonly onExit: () => void;
}

interface SessionTerminal {
  readonly containerRef: RefObject<HTMLDivElement>;
  readonly frameRef: RefObject<HTMLDivElement>;
  readonly phase: TerminalPhase;
  readonly notice: string | null;
  /** Phase `live` can precede the first handshake, so trust this result: false means nothing was written. */
  readonly send: (bytes: Uint8Array) => boolean;
  /** Cleared the moment the socket closes, which `phase` can trail during a wake probe. */
  readonly isLive: () => boolean;
  readonly focus: () => void;
  readonly blur: () => void;
  readonly applicationCursorKeys: () => boolean;
  readonly ctrlArmed: boolean;
  readonly setCtrlArmed: (v: boolean) => void;
  readonly contentBottomPx: () => number;
  readonly onRender: (cb: () => void) => () => void;
}

export function useSessionTerminal({ env, paneId, awaitAgent, focusOnOpen, focusOnTap, onExit }: Args): SessionTerminal {
  const containerRef = useRef<HTMLDivElement>(null);
  // The hairline around the terminal. Sized from the terminal's own box rather than from the space it
  // was given — see the render for why those are never the same thing.
  const frameRef = useRef<HTMLDivElement>(null);
  const [closeInfo, setCloseInfo] = useState<{ code: number; reason: string } | null>(null);
  // Monotonic effect key. Bumping it re-runs the terminal effect, which is how both the boot-race
  // retry and a reconnect open a new socket. NEVER reset — resetting is also a bump, so it would
  // tear down the very socket that just succeeded.
  const [attempt, setAttempt] = useState(0);
  const [starting, setStarting] = useState(awaitAgent);
  const startedAtRef = useRef(0);
  // Recovery state, all of it deliberately outside the effect so it survives the re-run that a
  // reconnect IS.
  const [reconnectInfo, setReconnectInfo] = useState<{ attempts: number; reason: string } | null>(null);
  const backoffRef = useRef(0); // exponent for the next delay; safe to reset, unlike `attempt`
  const everOpenRef = useRef(false); // a handshake completed at least once — see the cold-start gate
  const everLiveRef = useRef(false); // output has flowed once, so a reconnect must not re-buffer
  const lastAttemptAtRef = useRef(0); // floor between attach attempts, whichever trigger fired
  const closeCodeRef = useRef<number | null>(null); // the verdict a resume must respect
  const { resolved } = useTheme();
  const resolvedRef = useRef<"light" | "dark">(resolved);
  resolvedRef.current = resolved;
  const termRef = useRef<Terminal | null>(null);
  // Drop-to-attach state. `liveRef`/`sendInputRef` bridge the drop handlers (outside the terminal
  // effect) to the effect-owned `live` flag and WebSocket, so a drop only uploads/injects on a live
  // session and never writes to a closed socket.
  const liveRef = useRef(false);
  const sendInputRef = useRef<((bytes: Uint8Array) => boolean) | null>(null);
  const [checking, setChecking] = useState(false);
  // Read through refs so that changing one never reconnects a live session.
  const focusOnOpenRef = useRef(focusOnOpen);
  focusOnOpenRef.current = focusOnOpen;
  const focusOnTapRef = useRef(focusOnTap);
  focusOnTapRef.current = focusOnTap;
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;
  const renderListenersRef = useRef(new Set<() => void>());
  const renderSubRef = useRef<{ dispose: () => void } | null>(null);
  // Called on subscribe and on each new Terminal, so listeners outlive a reconnect.
  const bindRender = useCallback(() => {
    if (renderSubRef.current !== null || renderListenersRef.current.size === 0) return;
    renderSubRef.current = termRef.current?.onRender(() => { for (const cb of renderListenersRef.current) cb(); }) ?? null;
  }, []);

  // Sticky Ctrl for the on-screen key bar. The ref is what the terminal effect reads — it closes
  // over its own scope and would otherwise capture the first render's value forever.
  const [ctrlArmed, setCtrlArmed] = useState(false);
  const ctrlArmedRef = useRef(false);
  ctrlArmedRef.current = ctrlArmed;

  // Auto-close on normal exit: the server mints code 1000 in exactly one place —
  // pty-bridge.ts "pty exited" — and the teardown below nulls ws.onclose before ws.close(), so a
  // user-initiated close never reaches this path. 1 s lets the "session ended" banner register.
  // Unconditional — no hasSelection guard. Failure codes
  // (4000/4001/1013) keep the modal open with the reason.
  useEffect(() => {
    if (closeInfo?.code !== 1000) return;
    const t = setTimeout(() => { onExitRef.current(); }, 1000);
    return () => { clearTimeout(t); };
  }, [closeInfo]);

  useEffect(() => {
    const el = containerRef.current;
    if (el === null) return;

    const term = createTerminal(resolvedRef.current);
    termRef.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    if (focusOnOpenRef.current) term.focus();

    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    // Only a measured grid is worth sending. `proposeDimensions()` returns undefined while the
    // container has no laid-out size, and `term.cols/rows` then still hold xterm's untouched 80x24 —
    // exactly the narrow value that used to squeeze the pane. No measurement, no query: the server
    // then uses the last panel size it saw.
    const measured = fit.proposeDimensions();
    const query = measured === undefined ? "" : `?cols=${String(measured.cols)}&rows=${String(measured.rows)}`;
    const ws = new WebSocket(`${proto}://${window.location.host}/api/sessions/${env}/${paneId}/attach${query}`);
    ws.binaryType = "arraybuffer";

    let disposed = false;
    if (startedAtRef.current === 0) startedAtRef.current = Date.now();
    lastAttemptAtRef.current = Date.now();
    closeCodeRef.current = null;
    // When awaiting the agent, hold output until the connection proves live so a fast-fail (4001)
    // attempt's herdr error blob is discarded, not flashed. A normal (non-await) attach writes at once.
    // `everLiveRef` exempts a RECONNECT: output has already flowed, so re-buffering it (and dropping
    // keystrokes for ATTACH_LIVE_AFTER_MS) on a session the operator has been using is just a stall.
    let live = !awaitAgent || everLiveRef.current;
    liveRef.current = live;
    const buffered: (string | Uint8Array)[] = [];
    let liveTimer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let probeTimer: ReturnType<typeof setTimeout> | undefined;
    let stableTimer: ReturnType<typeof setTimeout> | undefined;
    // Single-flight. `visibilitychange`, `pageshow` and an `onclose` can all land in the same tick,
    // and until the bump re-runs this effect the listeners below are still registered — so without
    // this a bfcache restore opens two attaches against one pane, which then fight for herdr's
    // takeover lock. Effect-local is the right scope: the next run genuinely starts fresh.
    let pending: "none" | "backoff" | "resume" | "probe" = "none";

    // Raw and unconditional. Kept for the liveness probe below, whose whole purpose is to WRITE —
    // deduplicating that send would defeat it.
    function sendResize(): void {
      fit.fit();
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
      }
    }

    // Everything driven by layout goes through the gate instead: a resize makes the application
    // repaint, and the copy it had already drawn is pushed into scrollback. See lib/resize-gate.ts.
    const resizeGate = createResizeGate({
      perform: () => { fit.fit(); return { cols: term.cols, rows: term.rows }; },
      emit: (dims) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "resize", ...dims }));
      },
    });

    function goLive(): void {
      if (live) return;
      live = true;
      liveRef.current = true;
      everLiveRef.current = true;
      setStarting(false);
      for (const d of buffered) term.write(d);
      buffered.length = 0;
    }

    /**
     * Arm the next attach. `delayMs` is what the caller wants; the floor is what pacing demands —
     * no two attempts within RECONNECT_BASE_MS of each other, whichever trigger fired. A zero
     * effective delay bumps synchronously rather than through a pointless macrotask.
     */
    function scheduleReconnect(delayMs: number, kind: "backoff" | "resume", reason: string): void {
      if (pending !== "none") return;
      pending = kind;
      setCloseInfo(null);
      setReconnectInfo({ attempts: backoffRef.current, reason });
      setChecking(false);
      const wait = Math.max(delayMs, lastAttemptAtRef.current + RECONNECT_BASE_MS - Date.now());
      if (wait <= 0) {
        setAttempt((a) => a + 1);
        return;
      }
      reconnectTimer = setTimeout(() => { setAttempt((a) => a + 1); }, wait);
    }

    ws.onopen = () => {
      setReconnectInfo(null);
      resizeGate.now(); // immediate: waiting would leave the first paint at the wrong size
      // Completing a handshake is not the same as having a connection. The limiter accepts the
      // upgrade and only then closes 1013, and a flapping server accepts every attach and drops it
      // — treating either as success would clear the backoff and switch on the unlimited retry for
      // a link that never worked. Surviving RECONNECT_STABLE_MS is the proof.
      stableTimer = setTimeout(() => {
        everOpenRef.current = true;
        backoffRef.current = 0;
      }, RECONNECT_STABLE_MS);
      if (awaitAgent) liveTimer = setTimeout(goLive, ATTACH_LIVE_AFTER_MS);
    };
    ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      if (disposed) return;
      const data = e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : e.data;
      if (live) term.write(data);
      else buffered.push(data);
    };
    ws.onclose = (e: CloseEvent) => {
      if (disposed) return;
      // A closed socket is no longer live: clear the ref the drop handler reads so a drop in the
      // window after close (modal lingers on a failure banner or the ~1s auto-dismiss) is refused
      // BEFORE it uploads — otherwise it writes an orphan temp file whose path can never be injected.
      // Only the ref is cleared, not the effect-local `live`, which shouldRetryAttach below still reads.
      liveRef.current = false;
      if (liveTimer !== undefined) clearTimeout(liveTimer);
      if (stableTimer !== undefined) clearTimeout(stableTimer); // died before it counted as working
      // Recorded BEFORE the boot-race branch, so a tab switch during that 1.2 s wait sees a 4001 and
      // leaves it alone instead of collapsing the retry to the attempt floor.
      closeCodeRef.current = e.code;
      // Boot race: retry a not-yet-live post-spawn attach (4001) until Claude registers or the window
      // elapses — the buffered error blob is dropped so the user only ever sees "starting…" then Claude.
      // `starting` is already true across the whole retry loop (init from awaitAgent, cleared only by
      // goLive/real-failure), so no setStarting here.
      if (shouldRetryAttach({ code: e.code, live, awaitAgent, elapsedMs: Date.now() - startedAtRef.current })) {
        retryTimer = setTimeout(() => { setAttempt((a) => a + 1); }, ATTACH_RETRY_DELAY_MS);
        return;
      }
      // The transport died — re-attach. Gated on having connected once, because a REJECTED UPGRADE
      // (bad origin, unknown env, malformed pane: rejectUpgrade in server/ws-attach.ts) never
      // becomes a WebSocket and so also reports 1006. Retrying that forever would bury a permanent
      // misconfiguration under a spinner; a socket that did connect is a corral restart or a frozen
      // phone, and those come back.
      if (shouldReconnectAfterClose(e.code)
        && (everOpenRef.current || backoffRef.current < RECONNECT_COLD_ATTEMPTS)) {
        // 1013 waits out the limiter rather than the backoff curve: the delay is sized to outlast
        // the server's reap of whatever is holding the slots.
        const nominal = e.code === 1013 ? RECONNECT_LIMIT_DELAY_MS : reconnectNominalMs(backoffRef.current);
        backoffRef.current += 1;
        scheduleReconnect(jitter(nominal, Math.random()), "backoff", closeMessage(e.code, e.reason));
        return;
      }
      if (!live) { for (const d of buffered) term.write(d); buffered.length = 0; } // real failure → show what came
      setStarting(false);
      setReconnectInfo(null);
      setCloseInfo({ code: e.code, reason: e.reason });
    };

    /**
     * The tab came back. `resumeAction` decides; this wires the decision up.
     *
     * A resume arriving mid-backoff cancels the wait instead of being swallowed by single-flight —
     * otherwise a phone picked up 5 s into a 30 s delay would sit out the other 25 for nothing.
     */
    function onResume(trigger: ResumeTrigger, persisted: boolean): void {
      if (disposed) return;
      const decision = resumeAction({
        trigger, persisted, readyState: ws.readyState, closeCode: closeCodeRef.current,
      });
      if (decision === "none") return;
      if (decision === "reconnect") {
        if (pending === "resume") return;
        if (pending === "backoff" || pending === "probe") {
          clearTimeout(reconnectTimer);
          clearTimeout(probeTimer);
          pending = "none";
        }
        backoffRef.current = 0;
        scheduleReconnect(0, "resume", "connection closed");
        return;
      }
      if (pending !== "none") return;
      pending = "probe";
      setChecking(true);
      // Poke the socket: WebKit updates a stale readyState on send, so this is what makes a dead
      // connection admit it. Folklore from bug reports rather than specified behaviour: if a device
      // ever shows it is not enough, the accurate replacement is an application-level ping/pong over
      // the existing text-control channel, which costs a protocol change on both sides.
      sendResize();
      probeTimer = setTimeout(() => {
        pending = "none";
        if (disposed) return;
        setChecking(false);
        // Ask the same question again rather than just re-reading readyState: a close can land
        // INSIDE the probe window, and its code decides. A 1009 paste or a 1000 exit arriving here
        // would otherwise be re-attached — and the setCloseInfo(null) below would wipe the reason
        // the operator needs, or cancel the auto-dismiss that a clean exit had already armed.
        if (resumeAction({
          trigger: "visible", persisted: false, readyState: ws.readyState, closeCode: closeCodeRef.current,
        }) !== "reconnect") return;
        backoffRef.current = 0;
        scheduleReconnect(0, "resume", "connection closed");
      }, RESUME_PROBE_MS);
    }

    const onVisibility = (): void => {
      if (document.visibilityState === "visible") onResume("visible", false);
    };
    // `persisted` says Safari restored this page from bfcache — where it force-closed the socket on
    // the way in, so the answer needs no probing.
    const onPageShow = (e: PageTransitionEvent): void => { onResume("pageshow", e.persisted); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);

    const input = attachTerminalInput({ term, el, ws, isLive: () => live, ctrlArmedRef, setCtrlArmed });
    sendInputRef.current = input.send;

    const detachCopyOnSelect = attachCopyOnSelect(term, el);

    const ro = new ResizeObserver(() => { resizeGate.later(); });
    ro.observe(el);
    const detachFrameSizing = attachFrameSizing(el, frameRef);
    // Without this the pane cannot be scrolled at all on a phone — why, in lib/touch-scroll.ts.
    const detachTouchScroll = attachTouchScroll(el);
    // The operator's scroll speed. Read once rather than watched: the gear lives in the app header,
    // which this modal covers, so the value cannot change while a terminal is on screen. Attached AFTER
    // the touch shim, but order does not matter — this listener is in the capture phase.
    const detachWheelGain = attachWheelGain(el, readTerminalPrefs().scrollSpeed);
    const detachSelectionGuard = attachForcedSelectionGuard(el);
    const detachTapGuard = attachTapFocusGuard(el, focusOnTapRef);
    bindRender();

    return () => {
      disposed = true;
      if (liveTimer !== undefined) clearTimeout(liveTimer);
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
      if (probeTimer !== undefined) clearTimeout(probeTimer);
      if (stableTimer !== undefined) clearTimeout(stableTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
      ro.disconnect();
      resizeGate.dispose();
      detachFrameSizing();
      detachTouchScroll();
      detachWheelGain();
      detachSelectionGuard();
      detachTapGuard();
      renderSubRef.current?.dispose();
      renderSubRef.current = null;
      input.detach();
      detachCopyOnSelect();
      // Closing the socket triggers the server-side SIGHUP→SIGKILL reap and releases herdr --takeover,
      // returning control to the operator's own terminal (a Task 0 verified property).
      ws.onclose = null;
      ws.close();
      term.dispose();
      termRef.current = null;
      liveRef.current = false;
      sendInputRef.current = null;
      setChecking(false); // the probe timer was just cancelled
    };
  }, [env, paneId, attempt, awaitAgent, bindRender]);

  // Recolor an already-open terminal when the theme switches (no reconnect).
  useEffect(() => {
    if (termRef.current !== null) termRef.current.options.theme = TERM_THEME[resolved];
  }, [resolved]);

  const send = useCallback((bytes: Uint8Array) => sendInputRef.current?.(bytes) ?? false, []);
  const isLive = useCallback(() => liveRef.current, []);

  // Conditional: with the bar's keys non-focusable this is normally a no-op, and calling
  // focus() on an already-focused textarea is itself what iOS answers by cycling the
  // keyboard. It stays as the recovery path for the ways a tap can still steal focus.
  const focus = useCallback(() => {
    const ta = termRef.current?.textarea;
    if (ta !== undefined && document.activeElement !== ta) termRef.current?.focus();
  }, []);

  const blur = useCallback(() => { termRef.current?.blur(); }, []);

  const applicationCursorKeys = useCallback(() => termRef.current?.modes.applicationCursorKeysMode ?? false, []);

  const contentBottomPx = useCallback(() => {
    const term = termRef.current;
    const el = containerRef.current;
    return term === null || el === null ? 0 : contentBottom(term, el);
  }, []);

  const onRender = useCallback((cb: () => void) => {
    renderListenersRef.current.add(cb);
    bindRender();
    return () => { renderListenersRef.current.delete(cb); };
  }, [bindRender]);

  // reconnecting > starting > closed: an awaitAgent session that drops before any output keeps `starting` true.
  let phase: TerminalPhase = checking ? "checking" : "live";
  let notice: string | null = null;
  if (reconnectInfo !== null) {
    phase = "reconnecting";
    notice = reconnectNominalMs(reconnectInfo.attempts) < RECONNECT_MAX_MS
      ? "reconnecting…"
      : `reconnecting… (attempt ${String(reconnectInfo.attempts)}, ${reconnectInfo.reason})`;
  } else if (starting) {
    phase = "starting";
    notice = "starting session…";
  } else if (closeInfo !== null) {
    phase = "closed";
    notice = closeMessage(closeInfo.code, closeInfo.reason);
  }

  return {
    containerRef, frameRef, phase, notice, send, isLive, focus, blur, applicationCursorKeys,
    ctrlArmed, setCtrlArmed, contentBottomPx, onRender,
  };
}
