import type { BoardFrame, BoardState, EnrichedTask, GlobalState, RecentCard } from "@shared/board-schema";
import { emptyDiagnostics } from "@shared/diagnostics-schema";
import type { SessionRow } from "@shared/schema";
import { act } from "@testing-library/react";
import { vi } from "vitest";

export const PHONE_QUERY = "(max-width: 639px), (pointer: coarse) and (max-height: 500px)";

export const nextPop = (): Promise<void> =>
  new Promise<void>((r) => { window.addEventListener("popstate", () => { r(); }, { once: true }); });

/** Back, settled once the browser has delivered it; anything it sets off is left to `waitFor`. */
export const back = (): Promise<void> => act(async () => {
  const popped = nextPop();
  window.history.back();
  await popped;
});

export function fakeMatchMedia(phone: boolean): { set: (next: boolean) => void } {
  let matches = phone;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() { return query === PHONE_QUERY && matches; },
    addEventListener: (_: string, cb: () => void) => { listeners.add(cb); },
    removeEventListener: (_: string, cb: () => void) => { listeners.delete(cb); },
  }));
  return { set: (next) => { act(() => { matches = next; for (const cb of [...listeners]) cb(); }); } };
}

export class FakeEventSource {
  static all: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: MessageEvent<string>) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) { FakeEventSource.all.push(this); }
  close(): void { this.closed = true; }
}

export const stream = (): FakeEventSource => {
  const es = FakeEventSource.all.filter((e) => !e.closed).at(-1);
  if (es === undefined) throw new Error("no open stream");
  return es;
};

export const emit = (frame: unknown): void => {
  act(() => { stream().onmessage?.(new MessageEvent("message", { data: JSON.stringify(frame) })); });
};

export function row(paneId: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    env: "laptop", paneId, status: "idle", agent: "claude", cwd: "/repo", tab: "spare", workspace: "app",
    sessionId: null, recap: null, recapAt: null, recapStatus: null, recapSource: null, statusline: null,
    statuslineStatus: null, claudeStatus: null, waitingFor: null, remoteControl: null, registryStatus: null,
    claudeName: null, claudeNameUserSet: null, ...over,
  };
}

export function link(paneId: string, status = "idle"): EnrichedTask["sessions"][number] {
  return {
    env: "laptop", paneId, tabId: "t", tabLabel: "tab", workspaceId: "w", workspaceLabel: "app",
    name: `name-${paneId}`, cwdSnapshot: "/repo", sessionId: `sid-${paneId}`,
    live: {
      status, model: null, ctxPct: null, detached: false, recap: null, recapAt: null, recapStatus: null,
      recapSource: null, statusline: null, claudeStatus: null, claudeName: null, waitingFor: null,
      remoteControl: null, registryStatus: null,
    },
  };
}

export function task(id: string, title: string, sessions: EnrichedTask["sessions"] = []): EnrichedTask {
  return {
    id, title, description: "", status: "todo", priority: null, sessions, createdAt: 1, updatedAt: 1,
    logCount: 0, noteCount: 0, lastLogAtMs: null,
  };
}

export function boardFrame(id: string, label: string, tasks: readonly EnrichedTask[] = []): BoardFrame {
  return {
    id, label, columns: [{ id: "todo", label: "Todo", type: "to-do" }], description: "",
    spawnPresets: [], defaultSpawnPresetId: null, tasks: [...tasks],
  };
}

export function globalState(over: Partial<GlobalState> = {}): GlobalState {
  return {
    unassigned: [], envs: { laptop: { reachable: true } }, attention: {}, accounts: [],
    diagnostics: emptyDiagnostics(), ...over,
  };
}

export function boardState(id: string, label: string, tasks: EnrichedTask[], over: Partial<GlobalState> = {}): BoardState {
  return { ...globalState(over), board: boardFrame(id, label, tasks), tasks };
}

export const card = (boardId: string, t: EnrichedTask): RecentCard =>
  ({ boardId, boardLabel: `label-${boardId}`, task: t, activityAtMs: 1 });

export interface Backend {
  boards: BoardFrame[] | null;
  recent: GlobalState | null;
  states: Record<string, BoardState>;
  readonly calls: string[];
}

/** `null` boards/recent make that route fail. */
export function fakeBackend(over: Partial<Backend> = {}): Backend {
  const backend: Backend = { boards: [], recent: null, states: {}, calls: [], ...over };
  FakeEventSource.all = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", (url: string) => {
    backend.calls.push(url);
    const body = url === "/api/boards" ? backend.boards
      : url === "/api/state?view=recent" ? backend.recent
        : backend.states[url.replace("/api/state?board=", "")] ?? null;
    return Promise.resolve(body === null
      ? new Response("{}", { status: 500 })
      : new Response(JSON.stringify(body), { status: 200 }));
  });
  return backend;
}
