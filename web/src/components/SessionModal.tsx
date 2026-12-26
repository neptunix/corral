import type { RecapSource, RecapStatus, RegistryStatus, StatuslineData } from "@shared/schema";
import { useEffect, useState, type JSX } from "react";

import { KeyBar } from "./KeyBar";
import { PastePrompt } from "./PastePrompt";
import { SessionMeta } from "./SessionMeta";
import { formatDropInjection, formatPaste } from "../lib/paste";
import { sessionStateLabel } from "../lib/session-state";
import { isFileDrag, uploadFile, UPLOAD_MAX_BYTES } from "../lib/upload";
import { useSessionTerminal } from "../lib/use-session-terminal";
import { useVisualViewport } from "../lib/use-visual-viewport";
import { overlayStyle } from "../lib/visual-viewport";

interface Props {
  readonly env: string;
  // Operator-facing display name for `env`; routing still uses `env`. Falls back to the id upstream.
  readonly envLabel: string;
  readonly paneId: string;
  readonly awaitAgent?: boolean;
  // Bound task's title, shown as the header's primary label; "" (unassigned opens) falls back to paneId.
  readonly title?: string;
  // herdr workspace label (≈ the repo). Shown in the header between the env and the session name; "" hides it.
  readonly workspace?: string;
  readonly recap?: string | null;
  // Health of the recap read and which rung of the ladder produced `recap`. Without the pair an empty
  // recap line is indistinguishable from a broken one — which is how the dead away_summary source hid
  // for a month (docs/adr/0005).
  readonly recapStatus?: RecapStatus | null;
  readonly recapSource?: RecapSource | null;
  readonly statusline?: StatuslineData | null;
  /** Claude's own name for the session, read live from its registry — not the herdr tab label. */
  readonly claudeName?: string | null;
  // Enables drop-to-attach (upload + path injection) for any env corral knows about.
  readonly canAttachFiles?: boolean;
  // Required, not optional: SessionStateFields declares these non-undefined, and under
  // exactOptionalPropertyTypes a `?:` prop widens to `| undefined` and no longer satisfies it.
  // App.tsx already defaults every one of them at the call site, so this costs nothing there.
  readonly status: string;
  readonly claudeStatus: string | null;
  readonly waitingFor: string | null;
  readonly remoteControl: boolean | null;
  readonly registryStatus: RegistryStatus | null;
  readonly onClose: () => void;
}

export function SessionModal({
  env, envLabel, paneId, awaitAgent = false, title = "", workspace = "", recap = null,
  recapStatus = null, recapSource = null, statusline = null, claudeName = null,
  canAttachFiles = false, status, claudeStatus, waitingFor, remoteControl, registryStatus, onClose,
}: Props): JSX.Element {
  const {
    containerRef, frameRef, phase, notice, send, focus, applicationCursorKeys, ctrlArmed, setCtrlArmed,
  } = useSessionTerminal({ env, paneId, awaitAgent, focusOnOpen: true, focusOnTap: true, onExit: onClose });
  // A probe after waking still counts: the socket is assumed good until it says otherwise.
  const live = phase === "live" || phase === "checking";
  const viewport = useVisualViewport(true);
  const [dragging, setDragging] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  // Set while a drop is uploading; null otherwise.
  const [dropProgress, setDropProgress] = useState<string | null>(null);
  // Open only when the clipboard could not be read directly — see handlePasteButton.
  const [pastePrompt, setPastePrompt] = useState(false);

  // Esc closes (kills WS→PTY via the teardown effect). Separate effect so it doesn't churn the terminal.
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [onClose]);

  // Stop a stray file drop ANYWHERE on the page from navigating the browser to the file — which would
  // unload the SPA and destroy this live session. Files-gated so it never intercepts the board's
  // @dnd-kit card reordering (pointer-based, no native HTML5 file drag-drop). Separate effect so it
  // doesn't churn the terminal. Registered while the modal is mounted.
  useEffect(() => {
    function guard(e: DragEvent): void {
      if (e.dataTransfer !== null && isFileDrag(e.dataTransfer.types)) e.preventDefault();
    }
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);

  // Upload each dropped file to the session's env, then inject the returned path(s) into the pane. Gated on
  // `canAttachFiles` and a live session (so no orphan temp file is written for a drop that
  // can't be injected). Per-file requests: on a mid-batch failure we still inject whatever uploaded
  // successfully so far (those bytes are already on-host) and surface the error for the rest.
  // iOS has no paste menu to offer over the terminal (see KeyBar), so the bar's button reads the
  // clipboard itself. Same bytes as a real paste — formatPaste brackets it, so Claude Code treats a
  // multi-line clipboard as one paste instead of a run of Enters.
  function injectPaste(text: string): void {
    if (text === "") return;
    setDropError(null);
    send(formatPaste(text));
  }

  async function handlePasteButton(): Promise<void> {
    if (!live) { setDropError("session is not live — try again"); return; }
    // Direct read is one tap, so try it first. It is also the path that does not exist everywhere:
    // Firefox refuses readText outright, and an insecure origin serves no clipboard API at all.
    // Neither is an error worth showing — both just mean "ask the user to paste into a real field".
    try {
      // No availability check: lib.dom types `navigator.clipboard` as always present and it is not,
      // so a guard would be flagged as a redundant condition while the real absence still throws.
      // The throw is the check — a missing API, a refusal and a denied permission all land here, and
      // all three mean the same thing: fall back to a field the user can paste into.
      injectPaste(await navigator.clipboard.readText());
    } catch {
      setPastePrompt(true);
    }
  }

  async function handleDrop(e: React.DragEvent): Promise<void> {
    e.preventDefault();
    setDragging(false);
    if (!canAttachFiles) { setDropError("file attach is unavailable for this environment"); return; }
    if (!live) { setDropError("session is not live — try again"); return; }
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    const tooBig = files.find((f) => f.size > UPLOAD_MAX_BYTES);
    if (tooBig !== undefined) { setDropError(`"${tooBig.name}" exceeds the 25 MB limit`); return; }
    setDropError(null);
    const paths: string[] = [];
    try {
      for (const f of files) {
        setDropProgress(`uploading ${f.name}…`);
        paths.push(await uploadFile(env, f, (fraction) => {
          // The browser→corral leg is measurable; the corral→remote leg after it is not, so 100%
          // switches to a plain "sending" label rather than a bar that sits full for the slow part.
          setDropProgress(fraction < 1 ? `uploading ${f.name} ${String(Math.floor(fraction * 100))}%` : `sending ${f.name} to the session's host…`);
        }));
      }
    } catch (err) {
      setDropError(err instanceof Error ? err.message : String(err));
    } finally {
      setDropProgress(null);
      if (paths.length > 0) send(formatDropInjection(paths));
    }
  }

  // The scrim only exists where the panel does not already cover the screen. Below `sm` it does cover
  // it, so the scrim's one remaining effect was to darken the board showing THROUGH the panel —
  // muting the header without dimming anything the operator can actually see.
  return (
    <div
      className="fixed inset-0 flex items-center justify-center z-50 sm:bg-black/60"
      style={overlayStyle(viewport)}
      onClick={onClose}
    >
      <div
        // dvh, not vh: on iOS `vh` is the LARGE viewport (toolbars hidden), so with the Safari toolbars
        // shown a 90vh panel overflows the visible area — and `fixed inset-0` means it cannot be
        // scrolled to. The terminal is the flex child that absorbs the difference.
        //
        // Below `sm` the panel takes the whole screen — no inset, no radius, no side border. A 90%
        // panel on a phone spends a tenth of the shortest dimension there is on showing a board the
        // terminal is covering anyway, and the terminal is the only thing on this screen worth space.
        // Frosted only from `sm` up, and opaque below it. A translucent full-screen panel reveals
        // nothing — the board it would show through is entirely behind it — so on a phone the effect
        // costs a per-frame backdrop blur, which Safari charges for on every scroll, and returns a
        // muted header. On a desktop the panel is a window over the board, which is the whole point.
        // h-full, not h-[100dvh]: the overlay is what tracks the keyboard (visual-viewport.ts), and a
        // panel measured against the viewport instead would overflow it — centred by the flex parent,
        // so the overflow splits evenly and the key bar lands back under the keyboard.
        className="relative bg-card border-border shadow-2xl w-screen h-full flex flex-col overflow-hidden sm:bg-card/85 sm:backdrop-blur-md sm:w-[90vw] sm:h-[90dvh] sm:rounded-lg sm:border"
        onClick={(e) => { e.stopPropagation(); }}
        onDragEnter={(e) => { if (canAttachFiles && isFileDrag(e.dataTransfer.types)) { e.preventDefault(); setDragging(true); } }}
        onDragOver={(e) => { if (canAttachFiles && isFileDrag(e.dataTransfer.types)) e.preventDefault(); }}
        onDragLeave={(e) => { const rt = e.relatedTarget; if (!(rt instanceof Node) || !e.currentTarget.contains(rt)) setDragging(false); }}
        onDrop={(e) => { void handleDrop(e); }}
      >
        {/* Which fields survive a phone: the ones that say WHAT this session is and whether it needs
            you. The address (pane, env), the workspace and the session name are all recoverable from
            the card you opened this from, so below `sm` they give way — unwrapped, they took three
            lines of a 390px screen before the terminal even started. */}
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border shrink-0 sm:px-4">
          <span className="text-foreground text-sm font-semibold truncate">{title !== "" ? title : paneId}</span>
          <span className="hidden shrink-0 text-xs text-muted-foreground/70 sm:inline">{title !== "" ? `${paneId} · ${envLabel}` : envLabel}</span>
          {/* Every text child of this row must be able to give way, and the ✕ must not. The row does
              not wrap and the panel clips it, so one child that refuses to shrink pushes whatever
              follows past the edge — and below `sm` the panel covers the backdrop, so tapping outside
              no longer closes and a phone has no Esc: the ✕ is the only way out. Both the state
              (which carries a free-form `waitingFor`) and the close/drop messages (whose text comes
              from the server) are unbounded, so both truncate rather than shove. */}
          <span
            className="min-w-0 truncate text-xs text-muted-foreground"
            title={sessionStateLabel({ status, claudeStatus, waitingFor, registryStatus })}
          >
            · {sessionStateLabel({ status, claudeStatus, waitingFor, registryStatus })}
          </span>
          {workspace !== "" && (
            <span className="hidden text-xs text-muted-foreground/60 truncate sm:inline" title={workspace}>· {workspace}</span>
          )}
          {claudeName !== null && (
            <span className="hidden text-xs text-muted-foreground/60 truncate sm:inline" title={claudeName}>· {claudeName}</span>
          )}
          {phase === "starting" && (
            <span className="min-w-0 truncate text-xs text-warning">· {notice}</span>
          )}
          {/* Recovery is automatic, so this row is the whole of its surface — no button, nothing to
              press. It still has to SAY something: a terminal sitting out a backoff and a hung one
              look identical otherwise. Once the delay has reached its cap the bare word stops being
              enough — a corral that is merely down and a permanent 403 both spin forever — so the
              attempt count and the close reason join it.

              Precedence in this one-line row: reconnecting > starting > closed. Reconnecting wins
              over "starting session…" because an awaitAgent session whose transport dies before
              output ever flowed keeps `starting` true for the whole outage — ranking it first left
              the recovery, its attempt count and its reason invisible for exactly as long as they
              mattered. */}
          {phase === "reconnecting" && (
            <span className="min-w-0 truncate text-xs text-warning">· {notice}</span>
          )}
          {phase === "closed" && notice !== null && (
            <span className="min-w-0 truncate text-xs text-warning" title={notice}>· {notice}</span>
          )}
          {dropProgress !== null && (
            <span className="min-w-0 truncate text-xs text-muted-foreground" title={dropProgress}>· {dropProgress}</span>
          )}
          {dropError !== null && (
            <span className="min-w-0 truncate text-xs text-warning" title={dropError}>· {dropError}</span>
          )}
          {/* `true` only. `false` and `null` both render nothing, and that is deliberate even though
              they look identical here: `null` means corral has no record and cannot say, `false` is a
              positive "not connected". Do NOT collapse them with a nullish default.
              Read-only — Remote Control is turned on at launch and corral never changes it. */}
          {/* Grouped so the right edge holds regardless of which of these render: `ml-auto` used to
              live on whichever element happened to come first, which breaks the moment one of them is
              conditional on the viewport as well as on the data. */}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {remoteControl === true && (
              <span
                className="hidden text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded border border-border text-muted-foreground sm:inline"
                title="Remote Control is connected — this session is reachable from claude.ai"
              >remote</span>
            )}
            <button
              type="button"
              onClick={onClose}
              className="text-muted-foreground hover:text-foreground text-lg leading-none"
              title="Close (Esc)"
            >✕</button>
          </span>
        </div>
        <SessionMeta statusline={statusline} recap={recap} recapStatus={recapStatus} recapSource={recapSource} />
        {/* A hairline sitting directly on the terminal, in the same tone as the recap badge above it:
            xterm's background carries alpha (TERM_THEME), so on the frosted panel its edge is
            otherwise indistinguishable from the panel. No fill and no padding inside it — both could
            only be panel colour, which is a light frame around a dark terminal whenever the pane's
            own Claude theme disagrees with corral's, and corral cannot know that theme's background:
            it only flips the `base` field of the theme file, and the colours live inside Claude Code.

            The line is an OVERLAY whose height comes from the terminal's own box (see
            attachFrameSizing), rather than a border on the box holding it. The two differ by up to one row,
            because xterm rounds down to whole rows while its container resizes continuously — a
            border on the container would sit a ragged, window-size-dependent distance below the
            output. Here that leftover ends up outside the line, where it reads as panel margin.
            Horizontally the line is the container's own width; see attachFrameSizing for why nothing else
            is available to measure.

            The inset is deliberately tiny on a phone: every pixel of frame there is a pixel not spent
            on output. */}
        <div className="relative flex-1 min-h-0 m-0.5 sm:m-1">
          <div ref={containerRef} className="absolute inset-0 overflow-hidden" />
          <div
            ref={frameRef}
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 rounded border border-muted-foreground/30"
          />
        </div>
        <KeyBar
          ctrlArmed={ctrlArmed}
          onCtrlArmedChange={setCtrlArmed}
          applicationCursorKeys={applicationCursorKeys}
          // Same gated bridge the drop handler uses, so a press before the session is live, or after
          // it closed, is a no-op rather than a write to a dead socket.
          onKey={(seq) => { send(new TextEncoder().encode(seq)); }}
          refocus={focus}
          onPaste={() => { void handlePasteButton().finally(focus); }}
        />
        {pastePrompt && (
          <PastePrompt
            onCancel={() => { setPastePrompt(false); focus(); }}
            onText={(text) => { setPastePrompt(false); injectPaste(text); focus(); }}
          />
        )}
        {dragging && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/40 backdrop-blur-sm pointer-events-none">
            <span className="text-foreground text-sm font-medium rounded-md border border-border bg-card/80 px-4 py-2">
              Drop files to attach
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
