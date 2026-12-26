// @vitest-environment jsdom
import type { BoardFrame, BoardState, EnrichedSessionLink, EnrichedTask, SessionLink } from "@shared/board-schema";
import { EMPTY_DIAGNOSTICS } from "@shared/diagnostics-schema";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Board } from "../web/src/components/Board";
import { CardDialog } from "../web/src/components/CardDialog";
import { RestoreSessionModal } from "../web/src/components/RestoreSessionModal";
import { api } from "../web/src/lib/api";
import { useCardActions } from "../web/src/lib/use-card-actions";

beforeEach(() => {
  // dnd-kit measures layout with it, and jsdom has none.
  vi.stubGlobal("ResizeObserver", class {
    observe(): void { /* not under test */ }
    disconnect(): void { /* nothing observed */ }
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve: (value: T) => { resolve(value); } };
}

const BOARD: BoardFrame = {
  id: "b1", label: "Board one",
  columns: [{ id: "c1", label: "To do" }, { id: "cdone", label: "Done", type: "closed" }],
  tasks: [], description: "", spawnPresets: [], defaultSpawnPresetId: null,
};

const LINK: EnrichedSessionLink = {
  env: "work-local", paneId: "w1:p0", tabId: "t1", tabLabel: "card-a", workspaceId: "w1",
  workspaceLabel: "corral", name: "card-a", cwdSnapshot: "/repo/path",
  sessionId: "551754cc-ee7b-4b9f-a6a8-aa599f6eb6e3",
  live: {
    status: "idle", model: null, ctxPct: null, detached: false, recap: null, recapAt: null,
    recapStatus: null, recapSource: null, statusline: null, claudeStatus: null, claudeName: null,
    waitingFor: null, remoteControl: null, registryStatus: null,
  },
};

const SPAWNED: SessionLink & { idempotent: boolean } = {
  env: "work-local", paneId: "w1:p9", tabId: "t9", tabLabel: "card-b", workspaceId: "w1",
  workspaceLabel: "corral", name: "card-b", cwdSnapshot: "/repo/path", sessionId: null, idempotent: false,
};

const spawnReady = (): void => {
  vi.spyOn(api.envs, "spawnTargets").mockResolvedValue({ spaces: [{ workspaceId: "w1", label: "space" }], repos: [] });
};

const moveToDone = (): void => { fireEvent.change(screen.getByDisplayValue("To do"), { target: { value: "cdone" } }); };

async function launch(): Promise<void> {
  fireEvent.click(screen.getByRole("tab", { name: "▶ Run Claude" }));
  const run = screen.getByRole("button", { name: "Run Claude" });
  await waitFor(() => { expect(run).toHaveProperty("disabled", false); });
  fireEvent.click(run);
}

function makeTask(overrides: Partial<EnrichedTask> = {}): EnrichedTask {
  return {
    id: "t1", title: "Old title", description: "", status: "c1", priority: null,
    sessions: [], createdAt: 0, updatedAt: 0, logCount: 0, noteCount: 0, lastLogAtMs: null, ...overrides,
  };
}

function renderDialog(task: EnrichedTask, extra: { readonly fullScreen?: boolean; readonly boards?: readonly BoardFrame[] } = {}) {
  const spies = { onClose: vi.fn(), onChanged: vi.fn(), onDirtyChange: vi.fn(), onBusyChange: vi.fn() };
  const view = render(<CardDialog task={task} board={BOARD} tasks={[task]} boards={[BOARD]}
    envs={{ "work-local": { reachable: true } }} onOpenSession={vi.fn()}
    onMarkOptimistic={vi.fn()} onClearOptimistic={vi.fn()} {...spies} {...extra} />);
  return { ...view, ...spies };
}

const retitle = (): void => { fireEvent.change(screen.getByDisplayValue("Old title"), { target: { value: "New title" } }); };
const save = (): void => { fireEvent.click(screen.getByRole("button", { name: "Save" })); };

describe("CardDialog — moving a card with a live session into a closed column", () => {
  it("asks, and cancelling keeps the column, still saves the title, then closes", async () => {
    const task = makeTask({ sessions: [LINK] });
    const update = vi.spyOn(api.tasks, "update").mockResolvedValue({ ...task, sessions: [] });
    const { onClose } = renderDialog(task);

    retitle();
    fireEvent.change(screen.getByDisplayValue("To do"), { target: { value: "cdone" } });
    save();

    await screen.findByText("Move to Done?");
    await waitFor(() => { expect(screen.queryByText("Edit task")).toBeNull(); });
    expect(update).toHaveBeenCalledWith("b1", "t1", expect.objectContaining({ title: "New title", status: "c1" }));
    // The question lives in the dialog, so the owner must not unmount it yet.
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Move to Done?")).toBeNull();
  });

  it("reports busy while the move is being written", async () => {
    const task = makeTask({ sessions: [LINK] });
    vi.spyOn(api.tasks, "update").mockReturnValue(new Promise(() => undefined));
    const { onBusyChange } = renderDialog(task);

    fireEvent.change(screen.getByDisplayValue("To do"), { target: { value: "cdone" } });
    save();
    fireEvent.click(await screen.findByRole("button", { name: "Move only" }));

    await waitFor(() => { expect(onBusyChange).toHaveBeenLastCalledWith(true); });
  });
});

describe("CardDialog — answering the question closes it", () => {
  it.each(["Move only", "Move and close 1 session"])("closes with both flags down on %s", async (answer) => {
    const task = makeTask({ sessions: [LINK] });
    vi.spyOn(api.tasks, "update").mockResolvedValue({ ...task, sessions: [] });
    const close = vi.spyOn(api.tasks, "close").mockResolvedValue({ ok: true });
    const { onClose, onDirtyChange, onBusyChange } = renderDialog(task);
    const atClose: unknown[] = [];
    onClose.mockImplementation(() => { atClose.push(onDirtyChange.mock.lastCall?.[0] ?? false, onBusyChange.mock.lastCall?.[0] ?? false); });

    moveToDone();
    save();
    fireEvent.click(await screen.findByRole("button", { name: answer }));

    await waitFor(() => { expect(onClose).toHaveBeenCalledTimes(1); });
    expect(atClose).toEqual([false, false]);
    expect(close).toHaveBeenCalledTimes(answer === "Move only" ? 0 : 1);
  });

  it("lets the board reopen the card when the launch finishes before the answer does", async () => {
    const task = makeTask({ sessions: [LINK] });
    const move = deferred<typeof task & { sessions: [] }>();
    const spawned = deferred<typeof SPAWNED>();
    vi.spyOn(api.tasks, "update").mockReturnValue(move.promise);
    vi.spyOn(api.tasks, "spawn").mockReturnValue(spawned.promise);
    spawnReady();
    const boardState: BoardState = {
      board: { ...BOARD, tasks: [task] }, tasks: [task], unassigned: [], attention: {}, accounts: [],
      envs: { "work-local": { reachable: true } }, diagnostics: EMPTY_DIAGNOSTICS,
    };
    render(<Board boardState={boardState} boards={[boardState.board]} onOpenSession={vi.fn()}
      onMarkOptimistic={vi.fn()} onClearOptimistic={vi.fn()} onBoardStateChange={vi.fn()}
      pendingFixIssues={null} onFixIssuesConsumed={vi.fn()} />);

    fireEvent.click(screen.getByTitle("Edit task"));
    moveToDone();
    await launch();
    fireEvent.click(await screen.findByRole("button", { name: "Move only" }));
    await act(async () => { spawned.resolve(SPAWNED); await Promise.resolve(); });
    await act(async () => { move.resolve({ ...task, sessions: [] }); await Promise.resolve(); });
    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });

    fireEvent.click(screen.getByTitle("Edit task"));
    expect(screen.getByText("Edit task", { selector: "h2" })).toBeTruthy();
  });
});

describe("CardDialog — a status held for the question", () => {
  async function failedLaunchWithMove() {
    const task = makeTask({ sessions: [LINK] });
    vi.spyOn(api.tasks, "update").mockResolvedValue({ ...task, sessions: [] });
    vi.spyOn(api.tasks, "spawn").mockRejectedValue(new Error("spawn refused"));
    spawnReady();
    const spies = renderDialog(task);
    moveToDone();
    await launch();
    await screen.findByText("spawn refused");
    return spies;
  }

  it("is still unsaved after a failed launch and a cancelled move", async () => {
    const { onDirtyChange } = await failedLaunchWithMove();
    fireEvent.click(screen.getByRole("button", { name: "Cancel the move" }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  });

  it("is clean again after a second held move to the same column", async () => {
    const { onDirtyChange } = await failedLaunchWithMove();
    const answer = async (): Promise<void> => {
      fireEvent.click(await screen.findByRole("button", { name: "Move only" }));
      await waitFor(() => { expect(screen.queryByText("Move to Done?")).toBeNull(); });
    };
    const column = (from: string, to: string): void => {
      fireEvent.click(screen.getByRole("tab", { name: "Task" }));
      fireEvent.change(screen.getByDisplayValue(from), { target: { value: to } });
    };
    await answer();
    column("Done", "c1");
    retitle();
    await launch();
    await waitFor(() => { expect(onDirtyChange).toHaveBeenLastCalledWith(false); });
    column("To do", "cdone");
    await launch();
    await answer();
    await waitFor(() => { expect(onDirtyChange).toHaveBeenLastCalledWith(false); });
  });

  it("is clean once the held move is written", async () => {
    const { onDirtyChange, onClose } = await failedLaunchWithMove();
    fireEvent.click(screen.getByRole("button", { name: "Move only" }));
    await waitFor(() => { expect(onDirtyChange).toHaveBeenLastCalledWith(false); });
    expect(screen.queryByText("Move to Done?")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("CardDialog — a full-screen save sends only what changed", () => {
  it("leaves out the fields as opened, and sends nothing once they are written", async () => {
    const update = vi.spyOn(api.tasks, "update").mockResolvedValue({ ...makeTask(), sessions: [] });
    const spawn = vi.spyOn(api.tasks, "spawn").mockRejectedValue(new Error("spawn refused"));
    spawnReady();
    renderDialog(makeTask(), { fullScreen: true });
    retitle();
    await launch();
    await screen.findByText("spawn refused");
    await launch();
    await waitFor(() => { expect(spawn).toHaveBeenCalledTimes(2); });
    expect(update.mock.calls).toEqual([["b1", "t1", { title: "New title" }]]);
  });
});

describe("CardDialog — a desktop board move", () => {
  it("stays available with unsaved edits", () => {
    renderDialog(makeTask(), { boards: [BOARD, { ...BOARD, id: "b2", label: "Board two" }] });
    retitle();
    fireEvent.change(screen.getByDisplayValue("Board one"), { target: { value: "b2" } });
    expect(screen.getByRole("button", { name: "Move" })).toHaveProperty("disabled", false);
    expect(screen.queryByText("Save changes first")).toBeNull();
  });
});

describe("CardDialog — dirty and busy reports", () => {
  it("is dirty only while an edit differs from the card", () => {
    const { onDirtyChange } = renderDialog(makeTask());
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
    retitle();
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("tab", { name: "▶ Run Claude" }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("tab", { name: "Task" }));
    fireEvent.change(screen.getByDisplayValue("New title"), { target: { value: "Old title" } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("has both flags down by the time a successful save closes it", async () => {
    vi.spyOn(api.tasks, "update").mockResolvedValue({ ...makeTask(), sessions: [] });
    const { onClose, onDirtyChange, onBusyChange } = renderDialog(makeTask());
    const atClose: unknown[] = [];
    onClose.mockImplementation(() => { atClose.push(onDirtyChange.mock.lastCall?.[0], onBusyChange.mock.lastCall?.[0]); });
    retitle();
    save();
    await waitFor(() => { expect(onClose).toHaveBeenCalledTimes(1); });
    expect(atClose).toEqual([false, false]);
  });

  it("is clean after a save whose launch then failed", async () => {
    vi.spyOn(api.tasks, "update").mockResolvedValue({ ...makeTask(), sessions: [] });
    vi.spyOn(api.envs, "spawnTargets").mockResolvedValue({ spaces: [{ workspaceId: "w1", label: "space" }], repos: [] });
    vi.spyOn(api.tasks, "spawn").mockRejectedValue(new Error("spawn refused"));
    const { onClose, onDirtyChange, onBusyChange } = renderDialog(makeTask());

    retitle();
    fireEvent.click(screen.getByRole("tab", { name: "▶ Run Claude" }));
    const run = screen.getByRole("button", { name: "Run Claude" });
    await waitFor(() => { expect(run).toHaveProperty("disabled", false); });
    fireEvent.click(run);

    await screen.findByText("spawn refused");
    expect(onBusyChange).toHaveBeenCalledWith(true);
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each(["save", "delete"] as const)("is busy while a %s is in flight, and not after it fails", async (kind) => {
    let fail = (): void => undefined;
    const pending = new Promise<never>((_, reject) => { fail = () => { reject(new Error("refused")); }; });
    vi.spyOn(api.tasks, "update").mockReturnValue(pending);
    vi.spyOn(api.tasks, "delete").mockReturnValue(pending);
    const { onBusyChange } = renderDialog(makeTask());

    if (kind === "save") { retitle(); save(); }
    else {
      fireEvent.click(screen.getByRole("button", { name: "Delete task" }));
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    }
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    await act(async () => { fail(); await Promise.resolve(); });
    await screen.findByText("refused");
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it("reports both flags down on unmount", () => {
    vi.spyOn(api.tasks, "update").mockReturnValue(new Promise(() => undefined));
    const { unmount, onDirtyChange, onBusyChange } = renderDialog(makeTask());
    retitle();
    save();
    unmount();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });
});

describe("CardDialog — full screen", () => {
  it("fills the visible area with phone-sized controls, and only when asked", () => {
    renderDialog(makeTask(), { fullScreen: true });
    const classes = screen.getByRole("dialog").className;
    for (const c of ["h-[100dvh]", "pt-[env(safe-area-inset-top)]", "pb-[env(safe-area-inset-bottom)]", "[&_button]:min-h-11", "[&_textarea]:text-base"]) {
      expect(classes).toContain(c);
    }
    cleanup();
    renderDialog(makeTask());
    const desktop = screen.getByRole("dialog").className;
    expect(desktop).not.toContain("dvh");
    expect(desktop).not.toContain("min-h-11");
  });
});

describe("CardDialog — full screen with a keyboard up", () => {
  const keyboard = { height: 430, offsetTop: 12, addEventListener: () => undefined, removeEventListener: () => undefined };

  it("fits the visible area, and leaves the desktop dialog alone", () => {
    vi.stubGlobal("visualViewport", keyboard);
    renderDialog(makeTask(), { fullScreen: true });
    expect(screen.getByRole("dialog").style.height).toBe("430px");
    expect(screen.getByRole("dialog").style.top).toBe("12px");
    cleanup();
    renderDialog(makeTask());
    expect(screen.getByRole("dialog").getAttribute("style")).toBeNull();
  });
});

describe("CardDialog — full screen backdrop", () => {
  it("does not close on a tap in the safe-area padding", () => {
    const { onClose } = renderDialog(makeTask(), { fullScreen: true });
    fireEvent.click(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("useCardActions — resume", () => {
  it("rejects on a refusal and drops the optimistic state", async () => {
    vi.spyOn(api.tasks, "resume").mockRejectedValue(new Error("env unreachable"));
    const onClearOptimistic = vi.fn();
    const task = makeTask({ sessions: [LINK] });
    const { result } = renderHook(() => useCardActions({
      board: BOARD, tasks: [task], onChanged: vi.fn(), onMarkOptimistic: vi.fn(), onClearOptimistic,
    }));
    await expect(result.current.resumeSession("t1", LINK.env, LINK.paneId, LINK.sessionId)).rejects.toThrow("env unreachable");
    expect(onClearOptimistic).toHaveBeenCalledTimes(1);
  });
});

describe("RestoreSessionModal — a restore that reports back", () => {
  const props = { name: "card-a", sessionId: LINK.sessionId, lastActive: null, resumable: true };

  it("stays open with the message, retries on a second tap, and closes on success", async () => {
    const onRestore = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("env unreachable"))
      .mockResolvedValueOnce();
    const onClose = vi.fn();
    render(<RestoreSessionModal {...props} onRestore={onRestore} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(screen.getByRole("button", { name: "Restoring…" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    await screen.findByText("env unreachable");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => { expect(onClose).toHaveBeenCalledTimes(1); });
    expect(onRestore).toHaveBeenCalledTimes(2);
  });

  it("closes at once when the restore returns nothing", () => {
    const onClose = vi.fn();
    render(<RestoreSessionModal {...props} onRestore={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
