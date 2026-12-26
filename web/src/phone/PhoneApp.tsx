import { computeRollup, emptyDiagnostics } from "@shared/diagnostics-schema";
import { isWaiting } from "@shared/session-state";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from "react";

import { BoardScreen } from "./BoardScreen";
import { BottomBar } from "./BottomBar";
import { NewScreen } from "./NewScreen";
import { PhoneHeader, StreamNotice } from "./PhoneHeader";
import { PhoneLayers } from "./PhoneLayers";
import { RecentScreen } from "./RecentScreen";
import { STALE } from "./screens";
import { useNewSession } from "./use-new-session";
import { usePhoneData } from "./use-phone-data";
import { usePhoneNav, type Layer, type PhoneScreen } from "./use-phone-nav";
import { FinishedKeysContext } from "../components/AttentionMarks";
import { countStates, documentTitle, finishedKeys } from "../lib/attention";
import { readBoard, rememberBoard } from "../lib/column-pick";
import { badgeCount, pickSnapshot, renderedChecks } from "../lib/diagnostics-view";
import { useVisualViewport } from "../lib/use-visual-viewport";
import { overlayStyle } from "../lib/visual-viewport";

/** The open session's board, else the open card's, else the shown one. */
function streamBoard(layers: readonly Layer[], shown: string | null): string | null {
  const top = [...layers].reverse();
  const session = top.find((l) => l.kind === "session");
  const card = top.find((l) => l.kind === "card");
  return session?.session.boardId ?? card?.boardId ?? shown;
}

export function PhoneApp(): JSX.Element {
  const nav = usePhoneNav();
  const [chosen, setChosen] = useState(readBoard);
  const [boardId, setBoardId] = useState<string | null>(null);
  const shownBoard = nav.screen === "board" ? boardId : null;
  const data = usePhoneData(streamBoard(nav.layers, shownBoard));
  // A chosen board deleted elsewhere gives way to the first one.
  const next = data.boards.find((b) => b.id === chosen)?.id ?? data.boards[0]?.id ?? null;
  if (next !== boardId) setBoardId(next);

  const [held, setHeld] = useState(emptyDiagnostics);
  const incoming = data.global?.diagnostics ?? null;
  useEffect(() => { setHeld((cur) => pickSnapshot(cur, incoming)); }, [incoming]);
  const problems = badgeCount(computeRollup(renderedChecks(held, data.streamDown)));

  const attention = useMemo(() => data.global?.attention ?? {}, [data.global]);
  const finished = useMemo(() => finishedKeys(attention), [attention]);
  const blocked = countStates(Object.values(attention)).blocked;
  useEffect(() => { document.title = documentTitle(blocked); }, [blocked]);

  const unassignedWaiting = (data.global?.unassigned ?? []).filter(isWaiting).length;
  const waiting = Object.values(data.waitingByBoard).reduce((a, b) => a + b, 0);

  const session = useNewSession(nav);
  // The keyboard covers the bottom of `dvh`, and Start sits there.
  const viewport = useVisualViewport(nav.screen === "new");

  const scrollRef = useRef<HTMLElement>(null);
  // One scroller serves every screen, so each keeps its own position.
  const positions = useRef<Partial<Record<PhoneScreen, number>>>({});
  const boardView = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (scrollRef.current !== null) scrollRef.current.scrollTop = positions.current[nav.screen] ?? 0;
  }, [nav.screen]);
  const onBoardView = useCallback((view: string): void => {
    if (boardView.current !== null && boardView.current !== view) {
      positions.current.board = 0;
      if (scrollRef.current !== null) scrollRef.current.scrollTop = 0;
    }
    boardView.current = view;
  }, []);
  const lastScrolled = useRef<Element | null>(null);
  const select = (screen: PhoneScreen): void => {
    if (screen !== "recent" || nav.screen !== "recent") {
      // A second tap on New would pop and re-push the start's entry without a gesture.
      if (screen === "new" && nav.screen === "new") return;
      nav.go(screen);
      if (screen === "new") session.hold();
      return;
    }
    const cards = [...scrollRef.current?.querySelectorAll('[data-waiting="true"]') ?? []];
    const next = cards[(lastScrolled.current === null ? 0 : cards.indexOf(lastScrolled.current) + 1) % cards.length];
    if (next === undefined) return;
    lastScrolled.current = next;
    next.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  const boardLabel = data.boardState?.board.label ?? data.boards.find((b) => b.id === shownBoard)?.label ?? "Board";
  const openBoards = shownBoard === null ? undefined : (): void => { data.refresh(); nav.push({ kind: "boards" }); };
  const title = { recent: "Recent", board: boardLabel, new: "New session" }[nav.screen];

  return (
    <FinishedKeysContext.Provider value={finished}>
      <div style={overlayStyle(viewport)}
           className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-background pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] text-foreground">
        <PhoneHeader title={title} onTitle={nav.screen === "board" ? openBoards : undefined} more={{
          waiting: unassignedWaiting > 0,
          problems: problems > 0,
          onOpen: () => { nav.push({ kind: "more" }); },
        }} />
        <StreamNotice streamDown={data.streamDown} />
        <main ref={scrollRef} onScroll={(e) => { positions.current[nav.screen] = e.currentTarget.scrollTop; }}
              data-stale={nav.screen !== "new" && data.stale}
              className={`min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden ${STALE}`}>
          {nav.screen === "recent" ? <RecentScreen data={data} onPush={nav.push} onNew={() => { select("new"); }} />
            : nav.screen === "board" ? <BoardScreen data={data} boardId={shownBoard} onPush={nav.push} onView={onBoardView} />
              : <NewScreen data={data} session={session} viewed={boardId}
                           covered={nav.layers.length > 0} onPush={nav.push} />}
        </main>
        <BottomBar screen={nav.screen} waiting={waiting} onSelect={select} />
        <PhoneLayers nav={nav} data={data} waiting={unassignedWaiting} problems={problems}
                     diagnostics={held} onDiagnostics={setHeld}
                     board={boardId} onPickBoard={(id) => { rememberBoard(id); setChosen(id); }} />
      </div>
    </FinishedKeysContext.Provider>
  );
}
