// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boardFrame, emit, fakeBackend, fakeMatchMedia, globalState, row, task } from "./fixtures/phone";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { api } from "../web/src/lib/api";
import { PhoneApp } from "../web/src/phone/PhoneApp";

vi.mock("../web/src/phone/PhoneTerminal", () => ({
  PhoneTerminal: ({ layer: { session: s } }: { readonly layer: { readonly session: { readonly paneId: string } } }) =>
    <p data-testid="terminal">{s.paneId}</p>,
}));

beforeEach(() => {
  window.history.replaceState(null, "");
  fakeMatchMedia(true);
  vi.spyOn(api.sessions, "read").mockResolvedValue({ text: "", ctxPct: null, model: null, sessionName: null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const click = (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); };

async function openUnassigned(): Promise<void> {
  fakeBackend({ boards: [boardFrame("b1", "Kitchen", [task("t1", "soup")])] });
  render(<ThemeProvider><PhoneApp /></ThemeProvider>);
  emit(globalState({ unassigned: [row("p1", { status: "working", tab: "spare" })] }));
  click(/^More/);
  click(/^Unassigned sessions/);
  await screen.findByRole("button", { name: "＋ Create task" });
}

describe("Unassigned on a phone", () => {
  it("opens a tapped session as a terminal on its pane", async () => {
    await openUnassigned();
    fireEvent.click(screen.getByText(/working · app \/ spare/));
    expect(screen.getByTestId("terminal").textContent).toBe("p1");
  });

  it("creates a task from the session", async () => {
    const create = vi.spyOn(api.tasks, "fromSession").mockResolvedValue({ ...task("t2", "spare"), sessions: [] });
    await openUnassigned();
    click("＋ Create task");
    click("Create");
    await waitFor(() => {
      expect(create).toHaveBeenCalledWith("b1", {
        title: "spare", env: "laptop", paneId: "p1", name: "", tabLabel: "spare", workspaceLabel: "app",
      });
    });
  });

  it("assigns the session to a task", async () => {
    const attach = vi.spyOn(api.tasks, "attach").mockResolvedValue({ ok: true });
    await openUnassigned();
    click("⧉ Assign to task");
    click("Assign");
    await waitFor(() => { expect(attach).toHaveBeenCalledWith("b1", "t1", "laptop", "p1"); });
  });
});
